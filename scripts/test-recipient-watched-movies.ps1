[CmdletBinding()]
param([string]$Root = '')

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($Root)) { $Root = Split-Path -Parent $PSScriptRoot }
$Root = [IO.Path]::GetFullPath($Root)

function Assert-True([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Get-RendererFunctionDefinition {
    param([Management.Automation.Language.ScriptBlockAst]$Ast, [string]$Name, [string]$Renderer)
    $definition = $Ast.FindAll({
        param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $Name
    }, $true) | Select-Object -First 1
    Assert-True ($null -ne $definition) "Missing $Name in $Renderer"
    return $definition.Extent.Text
}

function Get-RendererModeBody {
    param([Management.Automation.Language.ScriptBlockAst]$Ast, [string]$Mode, [string]$Renderer)
    $condition = '$Mode -eq "' + $Mode + '"'
    $blocks = @($Ast.FindAll({
        param($node)
        $node -is [Management.Automation.Language.IfStatementAst]
    }, $false) | ForEach-Object { $_.Clauses } | Where-Object { $_.Item1.Extent.Text -ceq $condition })
    Assert-True ($blocks.Count -eq 1) "Missing or ambiguous $Mode lifecycle in $Renderer"
    return $blocks[0].Item2.Extent.Text
}

$renderers = @(
    [PSCustomObject]@{ Path='platforms/windows/TautWeekly.ps1'; PreviewBase='../assets' },
    [PSCustomObject]@{ Path='platforms/nas-docker/app/TautWeekly.ps1'; PreviewBase='assets' },
    [PSCustomObject]@{ Path='platforms/mac-docker/app/TautWeekly.ps1'; PreviewBase='assets' }
)
$requiredFunctions = @(
    'Get-OptionalStringProperty', 'Safe-Int', 'Get-RecipientWatchedMovies',
    'Get-NewsletterWatchedMovieCandidates', 'Get-NewsletterReleaseDisplayData',
    'Test-IncludedLibraryRow', 'Get-IncludedLibraryQueryScopes',
    'Test-RecipientHasWatchedMovie', 'Get-RecipientWatchedAssetSource',
    'Get-RecipientWatchedTitleIconHtml', 'Get-RecipientWatchedTitleHtml', 'Get-RecipientWatchedDesktopHeroPosterHtml',
    'Get-RecipientWatchedPlainTextSuffix', 'Get-ReleaseCardsHtml', 'Get-StatsMovieRowsHtml',
    'Get-StatsMovieRatingHtml', 'Get-StatsTvShowRowsHtml', 'Get-StatsTvShowRatingHtml', 'Get-StatsEpisodeRowsHtml'
)

$sharedDefinitions = @{}
foreach ($renderer in $renderers) {
    $path = Join-Path $Root $renderer.Path
    $tokens = $null
    $parseErrors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$parseErrors)
    Assert-True ($parseErrors.Count -eq 0) "Parser errors prevent watched-state testing: $($renderer.Path)"
    foreach ($name in $requiredFunctions) {
        $definition = Get-RendererFunctionDefinition -Ast $ast -Name $name -Renderer $renderer.Path
        if ($name -like '*Recipient*Watched*' -or $name -like 'Get-Stats*' -or $name -eq 'Get-NewsletterWatchedMovieCandidates') {
            if ($sharedDefinitions.ContainsKey($name)) {
                Assert-True ($definition.Replace('../assets/', 'assets/') -ceq $sharedDefinitions[$name].Replace('../assets/', 'assets/')) "Renderer drift in shared $name"
            } else { $sharedDefinitions[$name] = $definition }
        }
        Invoke-Expression $definition
    }

    function HtmlEncode([AllowNull()][object]$Value) { [Net.WebUtility]::HtmlEncode([string]$Value) }
    function Get-ImageSource { param($RatingKey, $PosterAssets, $ImageMode) 'posters/synthetic.jpg' }
    function Get-DesignGenreLine { param($Item) 'Drama' }
    function Get-DesignRatingLine { param($Item, $ImageMode) '2026' }
    function Get-StatsMovieRatingHtml { param($Item, $ImageMode) '2026' }
    function Truncate-Text { param($Text, $MaxChars) [string]$Text }
    function Get-TvEpisodeLinesHtml { param($Item, $ImageMode) '' }
    function Write-Log {
        param([string]$Message, [string]$Level = 'INFO')
        $script:WatchedLog.Add("$Level|$Message")
    }

    $script:Config = [PSCustomObject]@{ WatchedPercent = 85 }
    $script:LibraryFilterEnabled = $true
    $script:IncludedLibraryIdSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    [void]$script:IncludedLibraryIdSet.Add('10')
    $script:WatchedLog = [Collections.Generic.List[string]]::new()
    $script:HistoryCalls = [Collections.Generic.List[hashtable]]::new()
    $script:HistoryFailure = $false
    $script:HistoryPagination = $false
    $script:HistoryFirstPageMatch = $false
    $script:HistoryFixtureRows = $null
    function Invoke-TautulliApi {
        param([string]$Command, [hashtable]$Parameters)
        if ($Command -ne 'get_history') { throw "Unexpected command: $Command" }
        $script:HistoryCalls.Add($Parameters.Clone())
        if ($script:HistoryFailure) { throw 'Synthetic historical lookup failure' }
        if ($null -ne $script:HistoryFixtureRows) {
            $start = [int]$Parameters.start
            $count = [Math]::Min([int]$Parameters.length, $script:HistoryFixtureRows.Count - $start)
            $pageRows = @($script:HistoryFixtureRows.GetRange($start, $count).ToArray())
            return [PSCustomObject]@{ data = $pageRows; recordsFiltered = $script:HistoryFixtureRows.Count }
        }
        if ($script:HistoryPagination) {
            # v2.18.0 SQL pagination preserves the same API shape; history rows
            # omit redundant section_id while the query remains scoped.
            $pageRows = if ($Parameters.start -eq 0) {
                @(1..1000 | ForEach-Object {
                    [PSCustomObject]@{ user_id='1'; media_type='movie'; rating_key="partial-page-$_"; guid=''; watched_status=0.75; percent_complete=64; started=1 }
                })
            } elseif ($Parameters.start -eq 1000) {
                @([PSCustomObject]@{ user_id='1'; media_type='movie'; rating_key='historical-page-two'; guid='plex://movie/historical-page-two'; watched_status=1; percent_complete=100; started=1 })
            } else { throw 'Unexpected history offset' }
            if ($script:HistoryFirstPageMatch -and $Parameters.start -eq 0) {
                $pageRows[0].rating_key = 'historical-first-page'
                $pageRows[0].watched_status = 1
            }
            return [PSCustomObject]@{ recordsFiltered=1001; recordsTotal=1001; data=$pageRows }
        }
        [PSCustomObject]@{
            recordsFiltered = 11
            data = @(
                [PSCustomObject]@{ user_id='1'; media_type='movie'; rating_key='watched-key'; guid='plex://movie/watched'; watched_status=1; percent_complete=5; started=1 },
                [PSCustomObject]@{ section_id='10'; user_id='1'; media_type='movie'; rating_key='percent-key'; guid='plex://movie/percent'; watched_status=0; percent_complete=85 },
                [PSCustomObject]@{ section_id='10'; user_id='1'; media_type='movie'; rating_key='old-key'; guid='plex://movie/guid-match'; watched_status=1; percent_complete=100 },
                [PSCustomObject]@{ section_id='10'; user_id='1'; media_type='movie'; rating_key='unwatched-key'; guid='plex://movie/unwatched'; watched_status=0; percent_complete=84 },
                [PSCustomObject]@{ section_id='10'; user_id='1'; media_type='movie'; rating_key='partial-key'; guid='plex://movie/partial'; watched_status=0.75; percent_complete=64 },
                [PSCustomObject]@{ section_id='10'; user_id='1'; media_type='movie'; rating_key='quarter-key'; guid='plex://movie/quarter'; watched_status=0.25; percent_complete=21 },
                [PSCustomObject]@{ section_id='10'; user_id='1'; media_type='movie'; rating_key='half-key'; guid='plex://movie/half'; watched_status=0.50; percent_complete=43 },
                [PSCustomObject]@{ section_id='10'; user_id='2'; media_type='movie'; rating_key='other-user-key'; guid='plex://movie/other-user'; watched_status=1; percent_complete=100 },
                [PSCustomObject]@{ section_id='10'; media_type='movie'; rating_key='missing-user-key'; guid='plex://movie/missing-user'; watched_status=1; percent_complete=100 },
                [PSCustomObject]@{ section_id='10'; user_id='1'; media_type='episode'; rating_key='tv-key'; guid='plex://episode/tv'; watched_status=1; percent_complete=100 },
                [PSCustomObject]@{ section_id='99'; user_id='1'; media_type='movie'; rating_key='other-library-key'; guid='plex://movie/other-library'; watched_status=1; percent_complete=100 }
            )
        }
    }

    $state = Get-RecipientWatchedMovies -ExpectedUserId '1'
    Assert-True ($script:HistoryCalls.Count -eq 1) "$($renderer.Path) made the wrong history-query count"
    $query = $script:HistoryCalls[0]
    Assert-True ([string]$query.user_id -eq '1') "$($renderer.Path) did not scope history to the recipient"
    Assert-True ([string]$query.media_type -eq 'movie') "$($renderer.Path) did not scope history to movies"
    Assert-True ($query.ContainsKey('include_activity') -and $query.include_activity -eq 0) "$($renderer.Path) let Tautulli's active-session default affect historical watched state"
    Assert-True ([string]$query.section_id -eq '10') "$($renderer.Path) did not retain library scope"
    Assert-True (-not $query.ContainsKey('after') -and -not $query.ContainsKey('before')) "$($renderer.Path) limited watched state to the newsletter window"
    Assert-True ($state.RatingKeys.ContainsKey('watched-key')) "$($renderer.Path) ignored watched_status"
    Assert-True ($state.RatingKeys.ContainsKey('percent-key')) "$($renderer.Path) ignored WatchedPercent"
    Assert-True ($state.MetadataGuids.ContainsKey('plex://movie/guid-match')) "$($renderer.Path) lost GUID identity"
    foreach ($rejectedKey in @('unwatched-key','partial-key','quarter-key','half-key','other-user-key','missing-user-key','tv-key','other-library-key')) {
        Assert-True (-not $state.RatingKeys.ContainsKey($rejectedKey)) "$($renderer.Path) accepted forbidden history row $rejectedKey"
    }

    $otherState = Get-RecipientWatchedMovies -ExpectedUserId '2'
    Assert-True ($otherState.RatingKeys.Count -eq 1 -and $otherState.RatingKeys.ContainsKey('other-user-key')) "$($renderer.Path) did not isolate a second recipient's state"
    Assert-True (-not $otherState.RatingKeys.ContainsKey('watched-key') -and $state.RatingKeys.ContainsKey('watched-key')) "$($renderer.Path) reused or mutated another recipient's state"
    $callsBeforeMissingId = $script:HistoryCalls.Count
    $missingIdState = Get-RecipientWatchedMovies -ExpectedUserId ''
    Assert-True ($missingIdState.RatingKeys.Count -eq 0 -and $script:HistoryCalls.Count -eq $callsBeforeMissingId) "$($renderer.Path) queried unscoped history for a missing recipient"
    $script:Config.WatchedPercent = 90
    $higherThresholdState = Get-RecipientWatchedMovies -ExpectedUserId '1'
    Assert-True (-not $higherThresholdState.RatingKeys.ContainsKey('percent-key') -and $higherThresholdState.RatingKeys.ContainsKey('watched-key')) "$($renderer.Path) ignored the configured percentage or definitive watched status"
    $script:Config.WatchedPercent = 85

    $script:HistoryCalls.Clear()
    $script:HistoryPagination = $true
    $pagedState = Get-RecipientWatchedMovies -ExpectedUserId '1'
    Assert-True ($script:HistoryCalls.Count -eq 2) "$($renderer.Path) did not paginate historical recipient state"
    Assert-True ($script:HistoryCalls[0].start -eq 0 -and $script:HistoryCalls[1].start -eq 1000) "$($renderer.Path) used incorrect history page offsets"
    Assert-True ($pagedState.RatingKeys.Count -eq 1 -and $pagedState.RatingKeys.ContainsKey('historical-page-two')) "$($renderer.Path) lost the all-time watched movie beyond the first page"
    foreach ($pageQuery in $script:HistoryCalls) {
        Assert-True ($pageQuery.length -eq 1000 -and $pageQuery.include_activity -eq 0 -and $pageQuery.user_id -eq '1' -and $pageQuery.section_id -eq '10') "$($renderer.Path) changed query scope while paging"
        Assert-True (-not $pageQuery.ContainsKey('after') -and -not $pageQuery.ContainsKey('before')) "$($renderer.Path) applied a weekly window while paging"
    }
    $script:HistoryCalls.Clear()
    $emptyState = Get-RecipientWatchedMovies -ExpectedUserId '1' -Candidates @()
    $tvOnlyState = Get-RecipientWatchedMovies -ExpectedUserId '1' -Candidates @([PSCustomObject]@{Type='show';RatingKey='collision';MetadataGuid=''})
    Assert-True ($script:HistoryCalls.Count -eq 0 -and $emptyState.RatingKeys.Count -eq 0 -and $tvOnlyState.RatingKeys.Count -eq 0) "$($renderer.Path) scanned history without a visible movie"
    $script:HistoryFirstPageMatch = $true
    $firstCandidate = [PSCustomObject]@{ Type='movie'; RatingKey='historical-first-page'; MetadataGuid='' }
    $firstPageState = Get-RecipientWatchedMovies -ExpectedUserId '1' -Candidates @($firstCandidate,$firstCandidate)
    Assert-True ($script:HistoryCalls.Count -eq 1 -and $firstPageState.RatingKeys.ContainsKey('historical-first-page')) "$($renderer.Path) did not stop after all displayed candidates matched positively"
    $script:HistoryCalls.Clear()
    $unmatched = [PSCustomObject]@{Type='movie';RatingKey='never-watched';MetadataGuid='plex://movie/not-seen'}
    $unmatchedState = Get-RecipientWatchedMovies -ExpectedUserId '1' -Candidates @($firstCandidate,$unmatched)
    Assert-True ($script:HistoryCalls.Count -eq 2 -and $unmatchedState.RatingKeys.ContainsKey('historical-first-page') -and -not $unmatchedState.RatingKeys.ContainsKey('never-watched')) "$($renderer.Path) truncated unmatched historical lookup"
    $script:HistoryCalls.Clear()
    $lateState = Get-RecipientWatchedMovies -ExpectedUserId '1' -Candidates @([PSCustomObject]@{Type='movie';RatingKey='replaced-key';MetadataGuid='plex://movie/historical-page-two'})
    Assert-True ($script:HistoryCalls.Count -eq 2 -and $lateState.MetadataGuids.ContainsKey('plex://movie/historical-page-two')) "$($renderer.Path) lost a historical GUID-only match"
    $script:HistoryPagination = $false
    $script:HistoryFirstPageMatch = $false
    $script:HistoryCalls.Clear()
    $foreign = @(
        [PSCustomObject]@{Type='movie';RatingKey='other-user-key';MetadataGuid='plex://movie/other-user'},
        [PSCustomObject]@{Type='movie';RatingKey='other-library-key';MetadataGuid='plex://movie/other-library'}
    )
    $foreignState = Get-RecipientWatchedMovies -ExpectedUserId '1' -Candidates $foreign
    Assert-True ($foreignState.RatingKeys.Count -eq 0 -and $foreignState.MetadataGuids.Count -eq 0) "$($renderer.Path) accepted a foreign user/library candidate match"
    Write-Host "[PASS] Watched synthetic pagination: baseline=2 requests; all candidates found=1; no movies=0; unmatched or late GUID=2."

    # Shared keys, independent GUID aliases, and case-only duplicate candidates
    # must resolve once. A later repeat of a resolved alias cannot consume the
    # remaining count or add unrelated row identities to the scoped state.
    $script:HistoryCalls.Clear()
    $script:HistoryFixtureRows = [Collections.Generic.List[object]]::new()
    $script:HistoryFixtureRows.Add([PSCustomObject]@{section_id='10';user_id='1';media_type='movie';rating_key='SHARED';guid='plex://movie/ROW-GUID';watched_status=1;percent_complete=100})
    $script:HistoryFixtureRows.Add([PSCustomObject]@{section_id='10';user_id='1';media_type='movie';rating_key='repeat-must-not-appear';guid='plex://movie/GUID-A';watched_status=1;percent_complete=100})
    foreach ($invalid in @(
        @{section_id='10';user_id='2';media_type='movie';watched_status=1;percent_complete=100},
        @{section_id='99';user_id='1';media_type='movie';watched_status=1;percent_complete=100},
        @{section_id='10';media_type='movie';watched_status=1;percent_complete=100},
        @{section_id='10';user_id='1';media_type='episode';watched_status=1;percent_complete=100},
        @{section_id='10';user_id='1';media_type='movie';watched_status=0;percent_complete=0}
    )) {
        $invalid.rating_key = 'late-key'; $invalid.guid = 'plex://movie/guid-c'
        $script:HistoryFixtureRows.Add([PSCustomObject]$invalid)
    }
    while ($script:HistoryFixtureRows.Count -lt 1000) {
        $script:HistoryFixtureRows.Add([PSCustomObject]@{section_id='10';user_id='1';media_type='movie';rating_key='unmatched-padding';guid='plex://movie/unmatched-padding';watched_status=1;percent_complete=100})
    }
    $script:HistoryFixtureRows.Add([PSCustomObject]@{section_id='10';user_id='1';media_type='movie';rating_key='fresh-rekey';guid='plex://movie/GUID-C';watched_status=1;percent_complete=100})
    $aliases = @(
        [PSCustomObject]@{Type='movie';RatingKey='shared';MetadataGuid='plex://movie/guid-a'},
        [PSCustomObject]@{Type='movie';RatingKey='shared';MetadataGuid='plex://movie/guid-b'},
        [PSCustomObject]@{Type='movie';RatingKey='SHARED';MetadataGuid='plex://movie/GUID-A'},
        [PSCustomObject]@{Type='movie';RatingKey='independent-key';MetadataGuid='plex://movie/row-guid'},
        [PSCustomObject]@{Type='movie';RatingKey='late-key';MetadataGuid='plex://movie/guid-c'}
    )
    $aliasResults = @(Get-RecipientWatchedMovies -ExpectedUserId '1' -Candidates $aliases)
    Assert-True ($aliasResults.Count -eq 1) "$($renderer.Path) leaked lookup-index mutator output"
    $aliasState = $aliasResults[0]
    Assert-True ($script:HistoryCalls.Count -eq 2) "$($renderer.Path) stopped early after a repeated resolved alias or foreign/unwatched row"
    Assert-True ($aliasState.RatingKeys.Count -eq 2 -and $aliasState.RatingKeys.ContainsKey('shared') -and $aliasState.RatingKeys.ContainsKey('fresh-rekey')) "$($renderer.Path) lost key/GUID union matching or late rekey identity"
    Assert-True ($aliasState.MetadataGuids.Count -eq 2 -and $aliasState.MetadataGuids.ContainsKey('plex://movie/row-guid') -and $aliasState.MetadataGuids.ContainsKey('plex://movie/guid-c')) "$($renderer.Path) lost case-insensitive GUID identity"
    foreach ($notReturned in @('repeat-must-not-appear', 'independent-key', 'late-key', 'unmatched-padding')) {
        Assert-True (-not $aliasState.RatingKeys.ContainsKey($notReturned)) "$($renderer.Path) emitted an unmatched, resolved-repeat, or unproven candidate identity"
    }
    foreach ($query in $script:HistoryCalls) {
        Assert-True ($query.user_id -eq '1' -and $query.section_id -eq '10' -and $query.media_type -eq 'movie') "$($renderer.Path) widened indexed historical lookup scope"
    }
    $script:HistoryFixtureRows = $null
    Write-Host '[PASS] Indexed watched lookup: duplicate/case aliases, key/GUID union, resolved repeats, late GUIDs, recipient/library/privacy refusal, and clean output.'

    $savedConfig = $script:Config
    $script:Config = [PSCustomObject]@{ WatchedPercent=85; MaxMovies=1; MaxTv=0 }
    $displayMovies = @(
        [PSCustomObject]@{ Type='movie'; RatingKey='display-one'; MetadataGuid=''; ReleaseKey='movie:one' },
        [PSCustomObject]@{ Type='movie'; RatingKey='capped-away'; MetadataGuid=''; ReleaseKey='movie:two' }
    )
    $displayHero = [PSCustomObject]@{ Item=[PSCustomObject]@{Type='movie';RatingKey='hero-key';MetadataGuid='';ReleaseKey='movie:hero'};IsTrending=$false }
    $visible = @(Get-NewsletterWatchedMovieCandidates -ReleaseData ([PSCustomObject]@{Movies=$displayMovies;TV=@()}) -HotRelease $displayHero -QuietReleaseMode $false)
    Assert-True ($visible.Count -eq 2 -and @($visible.RatingKey) -contains 'display-one' -and @($visible.RatingKey) -contains 'hero-key' -and @($visible.RatingKey) -notcontains 'capped-away') "$($renderer.Path) widened the lookup beyond the displayed shelf/hero"
    $script:Config.MaxMovies = 0
    $displayHero.Item.Type = 'show'
    $none = @(Get-NewsletterWatchedMovieCandidates -ReleaseData ([PSCustomObject]@{Movies=$displayMovies;TV=@()}) -HotRelease $displayHero -QuietReleaseMode $false)
    Assert-True ($none.Count -eq 0) "$($renderer.Path) retained hidden movies or a TV hero"
    $script:Config = $savedConfig

    $watched = [PSCustomObject]@{ Type='movie'; RatingKey='watched-key'; MetadataGuid=''; Title='Watched Movie'; PosterRatingKey='watched-key'; Summary='Synthetic summary' }
    $guid = [PSCustomObject]@{ Type='movie'; RatingKey='new-key'; MetadataGuid='plex://movie/guid-match'; Title='GUID Movie'; PosterRatingKey='new-key'; Summary='Synthetic summary' }
    $unwatched = [PSCustomObject]@{ Type='movie'; RatingKey='unwatched-key'; MetadataGuid='plex://movie/unwatched'; Title='Unwatched Movie'; PosterRatingKey='unwatched-key'; Summary='Synthetic summary' }
    $tv = [PSCustomObject]@{ Type='show'; RatingKey='watched-key'; MetadataGuid='plex://movie/watched'; Title='TV Title'; PosterRatingKey='tv-key'; Summary='Synthetic summary'; SeasonCount=1; EpisodeCount=1; IsNewSeries=$true }

    Assert-True (Test-RecipientHasWatchedMovie $watched $state) "$($renderer.Path) did not match rating_key"
    Assert-True (Test-RecipientHasWatchedMovie $guid $state) "$($renderer.Path) did not match GUID"
    Assert-True (-not (Test-RecipientHasWatchedMovie $unwatched $state)) "$($renderer.Path) marked an unwatched movie"
    Assert-True (-not (Test-RecipientHasWatchedMovie $tv $state)) "$($renderer.Path) marked TV through a colliding key"

    $previewIcon = Get-RecipientWatchedTitleIconHtml $watched $state Preview $renderer.PreviewBase
    Assert-True ($previewIcon.Contains("src=`"$($renderer.PreviewBase)/watched.png`"")) "$($renderer.Path) used the wrong preview path"
    Assert-True ($previewIcon.Contains('width="16" height="16" alt="Watched" title="Watched"')) "$($renderer.Path) lost circular icon dimensions/accessibility"
    Assert-True ($previewIcon.Contains('vertical-align:middle;margin-left:8px;')) "$($renderer.Path) lost consistent icon centering/spacing"
    $emailIcon = Get-RecipientWatchedTitleIconHtml $watched $state Email $renderer.PreviewBase
    Assert-True ($emailIcon.Contains('src="cid:recipient_watched"')) "$($renderer.Path) lost the circular CID"
    Assert-True ((Get-RecipientWatchedTitleIconHtml $unwatched $state Preview $renderer.PreviewBase) -eq '') "$($renderer.Path) left an unwatched title gap"
    Assert-True ((Get-RecipientWatchedTitleIconHtml $tv $state Preview $renderer.PreviewBase) -eq '') "$($renderer.Path) changed TV title markup"

    $badge = Get-RecipientWatchedDesktopHeroPosterHtml $watched $state Email $renderer.PreviewBase 'cid:poster_synthetic' 'Watched Movie poster'
    Assert-True ($badge.Contains('src="cid:recipient_watched_desktop"')) "$($renderer.Path) lost the desktop CID"
    Assert-True ($badge.Contains('width="26" height="26" alt="Watched" title="Watched"')) "$($renderer.Path) lost desktop dimensions/accessibility"
    Assert-True ($badge.Contains('width="147" height="26"') -and $badge.Contains('width="7" height="26"') -and $badge.Contains('padding:5px 0 0;')) "$($renderer.Path) drifted from desktop table placement"
    Assert-True ($badge.Contains('<v:group') -and $badge.Contains('coordsize="180,275"') -and $badge.Contains('left:147;top:0;width:26;height:26;') -and $badge.Contains('left:0;top:5;width:180;height:270;')) "$($renderer.Path) lost fixed Outlook VML placement"
    $standardPoster = ($badge -split '<!--\[if !mso\]><!-- -->')[1]
    Assert-True (-not $standardPoster.Contains('position:') -and -not $standardPoster.Contains('z-index')) "$($renderer.Path) relies on unsupported webmail CSS positioning"
    $unwatchedPoster = Get-RecipientWatchedDesktopHeroPosterHtml $unwatched $state Preview $renderer.PreviewBase 'posters/synthetic.jpg' 'Unwatched Movie poster'
    Assert-True ($unwatchedPoster.StartsWith('<img src="posters/synthetic.jpg"') -and -not $unwatchedPoster.Contains('recipient-watched') -and -not $unwatchedPoster.Contains('<table')) "$($renderer.Path) left an unwatched poster gap"
    Assert-True ((Get-RecipientWatchedDesktopHeroPosterHtml $watched $state Preview $renderer.PreviewBase '' 'Missing poster') -eq '') "$($renderer.Path) rendered a floating badge without a poster"
    Assert-True ((Get-RecipientWatchedPlainTextSuffix $watched $state) -eq ' - Watched') "$($renderer.Path) lost plain-text semantics"
    Assert-True ((Get-RecipientWatchedPlainTextSuffix $tv $state) -eq '') "$($renderer.Path) changed plain-text TV"

    $previewTitle = Get-RecipientWatchedTitleHtml 'Watched Movie' $watched $state Preview $renderer.PreviewBase
    Assert-True ($previewTitle.Contains('<span style="vertical-align:middle;">Watched </span>') -and $previewTitle.Contains('<span class="recipient-watched-title-tail" style="white-space:nowrap;"><span style="vertical-align:middle;">Movie</span>' + $previewIcon)) "$($renderer.Path) lost centered text or orphan-free wrapping"
    Assert-True ((Get-RecipientWatchedTitleHtml 'Unwatched Movie' $unwatched $state Preview $renderer.PreviewBase) -ceq 'Unwatched Movie') "$($renderer.Path) changed unwatched title markup or spacing"
    Assert-True ((Get-RecipientWatchedTitleHtml 'TV Title' $tv $state Preview $renderer.PreviewBase) -ceq 'TV Title') "$($renderer.Path) changed TV title markup"
    $watchedCard = Get-ReleaseCardsHtml @($watched) @() Preview $state $renderer.PreviewBase Movie
    Assert-True ($watchedCard.Contains($previewTitle)) "$($renderer.Path) did not place the icon immediately after the card title"
    Assert-True ($watchedCard.Contains('vertical-align:middle;margin-left:8px;')) "$($renderer.Path) card spacing differs from hero spacing"
    $unwatchedCard = Get-ReleaseCardsHtml @($unwatched) @() Preview $state $renderer.PreviewBase Movie
    Assert-True (-not $unwatchedCard.Contains('recipient-watched-title-icon')) "$($renderer.Path) left watched markup in an unwatched card"
    $tv | Add-Member -NotePropertyName DesignImdbRating -NotePropertyValue '8.4'
    $tvCard = Get-ReleaseCardsHtml @($tv) @() Preview $state $renderer.PreviewBase TV
    Assert-True (-not $tvCard.Contains('recipient-watched-title-icon')) "$($renderer.Path) changed TV card rendering"
    Assert-True ($tvCard.Contains('alt="IMDb"') -and $tvCard.Contains('8.4') -and $tvCard.Contains('font-size:12px;font-weight:700;white-space:nowrap;')) "$($renderer.Path) main TV show-level IMDb fallback is not 12px"

    $statsRow = Get-StatsMovieRowsHtml @($watched) @() Preview
    Assert-True ($statsRow.Contains('>Watched Movie</div>') -and -not $statsRow.Contains('recipient-watched')) "$($renderer.Path) marked a personal movie recap"
    $unwatchedStats = Get-StatsMovieRowsHtml @($unwatched) @() Preview
    Assert-True (-not $unwatchedStats.Contains('recipient-watched-title-icon')) "$($renderer.Path) marked an unwatched recap item"

    $source = [IO.File]::ReadAllText($path)
    $footerStart = $source.IndexOf('    $trendingBlock = ""')
    $footerEnd = $source.IndexOf('    # Suppress empty weekly recap', $footerStart)
    $footerDefinition = $source.Substring($footerStart, $footerEnd - $footerStart)
    if ($sharedDefinitions.ContainsKey('Footer')) {
        Assert-True ($footerDefinition -ceq $sharedDefinitions['Footer']) "$($renderer.Path) has footer markup drift"
    } else { $sharedDefinitions['Footer'] = $footerDefinition }
    $heroPath = Join-Path (Split-Path -Parent $path) 'Pick-Of-The-Week.ps1'
    $heroAst = [Management.Automation.Language.Parser]::ParseFile($heroPath, [ref]$tokens, [ref]$parseErrors)
    Assert-True ($parseErrors.Count -eq 0) "Parser errors prevent shared hero testing: $heroPath"
    $hero = Get-RendererFunctionDefinition -Ast $heroAst -Name 'Get-NewsletterHeroHtml' -Renderer $heroPath
    $pickHero = Get-RendererFunctionDefinition -Ast $heroAst -Name 'Get-PickOfTheWeekHtml' -Renderer $heroPath
    Assert-True ($hero.Contains('Get-RecipientWatchedTitleHtml -EncodedTitle $title') -and $hero.Contains('>$mobileTitle</div>')) "$($renderer.Path) lost mobile hero placement"
    Assert-True ($hero.Contains('Get-RecipientWatchedDesktopHeroPosterHtml') -and $hero -match '(?m)^\s+\$poster\s*$') "$($renderer.Path) lost desktop hero placement"
    Assert-True ($source.Contains('Get-NewsletterHeroHtml -Item $hotItem -Art $designHero -RecipientWatchedMovies $RecipientWatchedMovies')) "$($renderer.Path) lost the automatic hero recipient state"
    Assert-True ($pickHero.Contains('Get-PickRecipientWatchedState $RecipientWatchedMovies') -and
        $pickHero.Contains('Get-NewsletterHeroHtml -Item $Pick.Item -Art $Pick.Art -RecipientWatchedMovies $watched')) "$($renderer.Path) lost the exact-GUID Pick hero recipient state"
    Assert-True (-not $source.Contains('$trendingTitleWithStatus')) "$($renderer.Path) marked compact footer Trending"
    Assert-True (-not $source.Contains('$trendWatchedSuffix')) "$($renderer.Path) marked compact footer Trending in plain text"
    Assert-True ($source.Contains('$watchedSuffix = Get-RecipientWatchedPlainTextSuffix -Item $_')) "$($renderer.Path) omitted main movie-card plain-text status"
    Assert-True ($source.Contains('Cid = "recipient_watched"; MediaType = "image/png"')) "$($renderer.Path) omitted circular MIME registration"
    Assert-True ($source.Contains('Cid = "recipient_watched_desktop"; MediaType = "image/png"')) "$($renderer.Path) omitted desktop MIME registration"
    $welcomeBody = Get-RendererModeBody -Ast $ast -Mode 'SendWelcome' -Renderer $renderer.Path
    $recipientBody = Get-RendererFunctionDefinition -Ast $ast -Name 'Prepare-NewsletterRecipient' -Renderer $renderer.Path
    $variantsBody = Get-RendererFunctionDefinition -Ast $ast -Name 'Build-AllEmailVariants' -Renderer $renderer.Path
    foreach ($body in @($welcomeBody, $recipientBody, $variantsBody)) {
        Assert-True ($body.Contains('$recipientWatchedMovies = Get-RecipientWatchedMovies -ExpectedUserId $user.UserId -Candidates')) "$($renderer.Path) lost exact-recipient collection in a render lifecycle"
    }
    $stateMember = '(?m)^\s*RecipientWatchedMovies\s*=\s*\$recipientWatchedMovies\s*$'
    Assert-True ($welcomeBody -match $stateMember -and $recipientBody -match $stateMember) "$($renderer.Path) lost watched state in the welcome or weekly presentation"
    $variants = @([regex]::Matches($variantsBody, '(?s)Key="([^"]+)"([^}]+)'))
    Assert-True ($variants.Count -eq 6) "$($renderer.Path) omitted a preview lifecycle presentation"
    foreach ($variant in $variants) {
        Assert-True ($variant.Groups[2].Value -match $stateMember) "$($renderer.Path) omitted watched state from the $($variant.Groups[1].Value) presentation"
    }
    $renderCalls = @{
        SendWelcome = 'Build-NewsletterContent -User $user -Presentation $welcomePresentation'
        PreviewAll  = 'Build-NewsletterContent -User $bundle.User -Presentation $bundle.Variants[$i]'
        SendTestAll = 'Build-NewsletterContent -User $bundle.User -Presentation $variant'
        Preview     = 'Build-NewsletterContent -User $result.User -Presentation $result'
        SendTest    = 'Build-NewsletterContent -User $result.User -Presentation $result'
        SendAll     = 'Build-NewsletterContent -User $result.User -Presentation $result'
    }
    foreach ($mode in $renderCalls.Keys) {
        $body = Get-RendererModeBody -Ast $ast -Mode $mode -Renderer $renderer.Path
        Assert-True ($body.Contains($renderCalls[$mode])) "$($renderer.Path) dropped recipient presentation in $mode"
    }

    # Exercise the real shared builder with disjoint histories and assert both
    # output formats receive the state belonging to the selected recipient.
    Invoke-Expression (Get-RendererFunctionDefinition -Ast $ast -Name 'Build-NewsletterContent' -Renderer $renderer.Path)
    function Build-NewsletterHtml {
        param($User, $RecipientWatchedMovies)
        [PSCustomObject]@{ User = $User; Watched = $RecipientWatchedMovies }
    }
    function Build-PlainText {
        param($User, $RecipientWatchedMovies)
        [PSCustomObject]@{ User = $User; Watched = $RecipientWatchedMovies }
    }
    $activeReleaseData = $activeHero = $topMovieGenre = $bingeChampion = $null
    $trendingTitle = $startLabel = $endLabel = ''
    $isQuietReleaseWeek = $false
    foreach ($watchedState in @($state, $otherState)) {
        $selectedUser = [PSCustomObject]@{ UserId = $watchedState.ExpectedUserId }
        $presentation = [PSCustomObject]@{
            Stats = $null; RecipientWatchedMovies = $watchedState; RecipientPlatform = $null
            RecentAccess = $false; WelcomeOnly = $false; SystemWarmingUp = $false; PosterAssets = @()
        }
        $email = Build-NewsletterContent -User $selectedUser -Presentation $presentation -Pick $null -ImageMode Email
        $preview = Build-NewsletterContent -User $selectedUser -Presentation $presentation -Pick $null -ImageMode Preview
        foreach ($output in @($email.Html, $email.Plain, $preview.Html)) {
            Assert-True ([object]::ReferenceEquals($output.User, $selectedUser) -and
                [object]::ReferenceEquals($output.Watched, $watchedState)) "$($renderer.Path) lost or reused watched history in shared rendering"
        }
    }

    $script:HistoryFailure = $true
    $failedState = Get-RecipientWatchedMovies -ExpectedUserId '1'
    Assert-True ($failedState.RatingKeys.Count -eq 0 -and $failedState.MetadataGuids.Count -eq 0) "$($renderer.Path) retained state after lookup failure"
    Assert-True ($script:WatchedLog.Count -eq 1 -and $script:WatchedLog[0] -like 'WARN|Historical recipient movie state was unavailable*') "$($renderer.Path) did not fail closed generically"
    Write-Host "[PASS] Recipient movie watched-state algorithm, privacy, markup, lifecycle: $($renderer.Path)"
}

$expectedAssets = [ordered]@{
    'watched.png' = @{ Hash='26744be4a08445006673cee9757e88937ff6a98406eca4acf6c4da4fc2b20498'; Width=20; Height=20 }
    'watched-desktop.png' = @{ Hash='714bbb0d84c41a22ad38717a52bf177029f8854ec3ace48e753c162d7e97a52e'; Width=26; Height=26 }
}
$assetRoots = @('platforms/windows/assets','platforms/nas-docker/app/assets-default','platforms/mac-docker/app/assets-default')
foreach ($assetRoot in $assetRoots) {
    foreach ($assetName in $expectedAssets.Keys) {
        $expected = $expectedAssets[$assetName]
        $assetPath = Join-Path (Join-Path $Root $assetRoot) $assetName
        Assert-True (Test-Path -LiteralPath $assetPath -PathType Leaf) "Missing watched asset: $assetRoot/$assetName"
        $bytes = [IO.File]::ReadAllBytes($assetPath)
        Assert-True ($bytes.Length -ge 8 -and [BitConverter]::ToString($bytes,0,8) -eq '89-50-4E-47-0D-0A-1A-0A') "$assetRoot/$assetName is not PNG"
        Assert-True ((Get-FileHash $assetPath -Algorithm SHA256).Hash.ToLowerInvariant() -eq $expected.Hash) "$assetRoot/$assetName changed from validated source"
        $width = ($bytes[16] -shl 24) -bor ($bytes[17] -shl 16) -bor ($bytes[18] -shl 8) -bor $bytes[19]
        $height = ($bytes[20] -shl 24) -bor ($bytes[21] -shl 16) -bor ($bytes[22] -shl 8) -bor $bytes[23]
        Assert-True ($width -eq $expected.Width -and $height -eq $expected.Height) "$assetRoot/$assetName has wrong dimensions"
        Assert-True ($bytes[24] -eq 8 -and $bytes[25] -eq 6) "$assetRoot/$assetName is not 8-bit RGBA with transparency"
    }
}
Write-Host '[PASS] Watched PNG type, dimensions, RGBA transparency, hashes, and package parity.'
