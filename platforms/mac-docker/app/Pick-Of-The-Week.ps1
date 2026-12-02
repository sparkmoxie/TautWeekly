function Get-PickPlexConnection {
    $context = Get-DesignPlexContext
    $serverUri = $null
    if (-not $context.Available -or
        -not [Uri]::TryCreate([string]$context.ServerUrl, [UriKind]::Absolute, [ref]$serverUri) -or
        $serverUri.Scheme -notin @('http', 'https') -or $serverUri.UserInfo -or $serverUri.Query -or $serverUri.Fragment) {
        return
    }

    try {
        $lookup = [Net.Dns]::GetHostAddressesAsync($serverUri.DnsSafeHost)
        if (-not $lookup.Wait(3000)) { return }
        $addresses = @($lookup.GetAwaiter().GetResult())
        if ($addresses.Count -eq 0) { return }

        foreach ($address in $addresses) {
            if ($address.IsIPv4MappedToIPv6) { $address = $address.MapToIPv4() }
            if ([Net.IPAddress]::IsLoopback($address)) { continue }
            $bytes = $address.GetAddressBytes()
            if ($bytes.Length -eq 4 -and (
                $bytes[0] -eq 10 -or
                ($bytes[0] -eq 172 -and ($bytes[1] -band 240) -eq 16) -or
                ($bytes[0] -eq 192 -and $bytes[1] -eq 168)
            )) { continue }
            if ($bytes.Length -eq 16 -and ($bytes[0] -band 254) -eq 252) { continue }
            return
        }
        return [PSCustomObject]@{ Uri = $serverUri; Addresses = $addresses }
    }
    catch { return }
}

function Get-PickPlexPagingValue {
    param([object]$Headers, [string]$Name)

    [Collections.Generic.IEnumerable[string]]$values = $null
    if (-not $Headers.TryGetValues($Name, [ref]$values)) { return '' }
    $entries = @($values)
    if ($entries.Count -ne 1 -or $entries[0] -cnotmatch '\A[0-9]+\z') { return '?' }
    return $entries[0]
}

function Invoke-PickPlexRequest {
    param([object]$Connection, [string]$Path, [string]$Accept, [int]$MaximumBytes = 1MB, [hashtable]$Paging)

    Add-Type -AssemblyName System.Net.Http
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    foreach ($address in $Connection.Addresses) {
        $remaining = 8000 - $deadline.ElapsedMilliseconds
        if ($remaining -le 0) { return }

        $handler = [Net.Http.HttpClientHandler]::new()
        $handler.AllowAutoRedirect = $false
        $handler.UseProxy = $false
        $handler.UseCookies = $false
        $client = [Net.Http.HttpClient]::new($handler)
        $client.Timeout = [TimeSpan]::FromMilliseconds($remaining)
        $client.MaxResponseContentBufferSize = $MaximumBytes

        $response = $null
        try {
            $client.DefaultRequestHeaders.Accept.ParseAdd($Accept)
            $client.DefaultRequestHeaders.Add('X-Plex-Token', [string](Get-DesignPlexContext).Token)
            if ($null -ne $Paging) {
                $client.DefaultRequestHeaders.Add('X-Plex-Container-Start', '0')
                $client.DefaultRequestHeaders.Add('X-Plex-Container-Size', [string]$Paging.Size)
            }
            # Connect to the checked numeric address so the client cannot repeat
            # DNS lookup. On both .NET engines, Host also supplies the name for
            # HTTPS SNI and certificate validation.
            $client.DefaultRequestHeaders.Host = $Connection.Uri.Authority
            $target = [UriBuilder]::new([Uri]($Connection.Uri.AbsoluteUri.TrimEnd('/') + $Path))
            $target.Host = $address.ToString()
            $response = $client.GetAsync($target.Uri, [Net.Http.HttpCompletionOption]::ResponseContentRead).GetAwaiter().GetResult()
            if ([int]$response.StatusCode -ne 200) { return }
            if ($null -ne $Paging) {
                $Paging.Start = Get-PickPlexPagingValue $response.Headers 'X-Plex-Container-Start'
                $Paging.Total = Get-PickPlexPagingValue $response.Headers 'X-Plex-Container-Total-Size'
            }
            $bytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
            if ($bytes.Length -gt 0) { return ,$bytes }
            return
        }
        catch [Net.Http.HttpRequestException] { }
        catch { return }
        finally {
            if ($null -ne $response) { $response.Dispose() }
            $client.Dispose()
        }
    }
}

function ConvertTo-PickPlexXml {
    param([string]$Content)

    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $reader = [Xml.XmlReader]::Create([IO.StringReader]::new($Content), $settings)
    try {
        $document = [Xml.XmlDocument]::new()
        $document.Load($reader)
        return ,$document
    }
    finally { $reader.Dispose() }
}

function Get-PickPlexXml {
    param([object]$Connection, [string]$Path, [hashtable]$Paging)

    $bytes = Invoke-PickPlexRequest -Connection $Connection -Path $Path -Accept 'application/xml' -Paging $Paging
    if ($null -eq $bytes) { return }
    return (ConvertTo-PickPlexXml -Content ([Text.Encoding]::UTF8.GetString($bytes)))
}

function Get-PickPlexIdentity {
    param([object]$Connection)

    $bytes = Invoke-PickPlexRequest -Connection $Connection -Path '/identity' -Accept 'application/json'
    if ($null -eq $bytes) { return }
    $body = [Text.Encoding]::UTF8.GetString($bytes)
    if ($body.TrimStart().StartsWith('<')) {
        $xml = ConvertTo-PickPlexXml -Content $body
        if ($xml.DocumentElement.Name -ceq 'MediaContainer') { return $xml.DocumentElement.GetAttribute('machineIdentifier') }
        return
    }

    $container = Get-TautWeeklyLibraryObjectValue ($body | ConvertFrom-Json) 'MediaContainer'
    return (Get-OptionalStringProperty -InputObject $container -Name 'machineIdentifier')
}

function Get-PickPlexSectionClaim {
    param([Xml.XmlElement]$Container, [Xml.XmlElement]$Item, [string]$SectionId)

    $verified = $false
    foreach ($node in @($Container, $Item)) {
        $id = $node.GetAttribute('librarySectionID')
        $key = $node.GetAttribute('librarySectionKey')
        if (($id -cne '' -and $id -cne $SectionId) -or
            ($key -cne '' -and $key -cne ('/library/sections/' + $SectionId))) { return }
        $verified = $verified -or $id -cne '' -or $key -cne ''
    }
    return $verified
}

function Test-PickPlexScopedMetadata {
    param([object]$Connection, [object]$Selection, [string]$Title)

    # Search only the saved, already verified library. The current exact
    # item's title narrows the request but cannot establish its identity.
    $Title = $Title.Trim()
    if ($Title.Length -gt 240) { return $false }
    $type = if ($Selection.Type -ceq 'movie') { 1 } else { 2 }
    $path = '/library/sections/{0}/all?type={1}&title={2}' -f $Selection.SectionId, $type, [Uri]::EscapeDataString($Title)
    $paging = @{ Size = 12 }
    $xml = Get-PickPlexXml -Connection $Connection -Path $path -Paging $paging
    if ($null -eq $xml -or -not $paging.ContainsKey('Start') -or
        $xml.DocumentElement.Name -cne 'MediaContainer') { return $false }

    $container = $xml.DocumentElement
    $rows = @($container.SelectNodes('./Video | ./Directory'))
    if ($rows.Count -gt $paging.Size -or $paging.Start -notin @('', '0') -or
        $container.GetAttribute('offset') -notin @('', '0')) {
        return $false
    }
    $reportedTotals = @(@($container.GetAttribute('totalSize'), $paging.Total) | Where-Object { $_ -cne '' })
    if ($reportedTotals.Count -eq 0 -and $rows.Count -eq $paging.Size) { return $false }
    foreach ($value in $reportedTotals) {
        [int]$total = 0
        if (-not [int]::TryParse($value, [ref]$total) -or $total -ne $rows.Count) { return $false }
    }
    $matchesByKey = @($rows | Where-Object { $_.GetAttribute('ratingKey') -ceq $Selection.RatingKey })
    if ($matchesByKey.Count -ne 1) { return $false }

    $row = $matchesByKey[0]
    return ($null -ne (Get-PickPlexSectionClaim -Container $container -Item $row -SectionId $Selection.SectionId) -and
        $row.GetAttribute('type') -ceq $Selection.Type -and
        $row.GetAttribute('guid') -ceq $Selection.Guid -and
        $row.GetAttribute('title').Trim() -ieq $Title -and
        $row.GetAttribute('deletedAt') -in @('', '0'))
}

function Get-PickPlexMetadata {
    param([object]$Connection, [object]$Selection, [switch]$IncludeDetails)

    # Native XML preserves the provider Rating children and the scalar fallback
    # rating when PMS versions serialize both under the same JSON key.
    $path = '/library/metadata/' + $Selection.RatingKey
    $xml = Get-PickPlexXml -Connection $Connection -Path ($path + '?includeOptionalElements=Rating')
    if ($null -eq $xml -or $xml.DocumentElement.Name -cne 'MediaContainer') { return }
    $container = $xml.DocumentElement
    $rows = @($container.SelectNodes('./Video | ./Directory'))
    if ($rows.Count -ne 1) { return }

    $row = $rows[0]
    $title = $row.GetAttribute('title')
    $guid = $row.GetAttribute('guid')
    $section = Get-PickPlexSectionClaim -Container $container -Item $row -SectionId $Selection.SectionId
    if ($null -eq $section -or $row.GetAttribute('ratingKey') -cne $Selection.RatingKey -or
        $row.GetAttribute('type') -cne $Selection.Type -or
        ($row.GetAttribute('deletedAt') -notin @('', '0')) -or
        ($guid -cne '' -and $guid -cne $Selection.Guid) -or
        [string]::IsNullOrWhiteSpace($title)) {
        return
    }
    if ((-not $section -or $guid -ceq '') -and
        -not (Test-PickPlexScopedMetadata -Connection $Connection -Selection $Selection -Title $title)) { return }

    if (-not $IncludeDetails) { return $true }
    return ,$row
}

function Get-PickRasterExtension {
    param([AllowNull()][byte[]]$Bytes)

    if ($null -eq $Bytes -or $Bytes.Length -lt 8) { return '' }
    if ($Bytes[0] -eq 255 -and $Bytes[1] -eq 216 -and $Bytes[2] -eq 255) { return '.jpg' }
    if ([BitConverter]::ToString($Bytes, 0, 8) -ceq '89-50-4E-47-0D-0A-1A-0A') { return '.png' }
    return ''
}

function Get-PickImageMediaType {
    param([string]$Path)

    if ([IO.Path]::GetExtension($Path) -ceq '.png') { return 'image/png' }
    return 'image/jpeg'
}

function Get-PickPlexArtworkPath {
    param([Xml.XmlElement]$Metadata, [string]$RatingKey, [switch]$Backdrop)

    $prefix = '/library/metadata/' + $RatingKey + '/'
    $fields = if ($Backdrop) { @('banner', 'art') } else { @('thumb') }
    $imageType = if ($Backdrop) { 'background' } else { 'coverPoster' }
    $allowedPath = '\A' + [regex]::Escape($prefix) + '(?:' + ($fields -join '|') + ')(?:/[0-9]{1,32})?\z'
    foreach ($field in $fields) {
        $path = $Metadata.GetAttribute($field)
        if ($path -cmatch $allowedPath) { return $path }
        if ($path -match '\A/library/metadata/([^/]+)(?:/|$)' -and $Matches[1] -cne $RatingKey) { return '' }
    }
    foreach ($image in $Metadata.SelectNodes('./Image')) {
        $path = $image.GetAttribute('url')
        if ($image.GetAttribute('type') -ceq $imageType -and $path -cmatch $allowedPath) { return $path }
    }
    # A verified item can ask PMS for its default poster directly. Never
    # request provider URLs or unrelated metadata paths supplied as artwork.
    if (-not $Backdrop) { return ($prefix + 'thumb') }
    return ''
}

function Save-PickPlexImage {
    param([object]$Connection, [string]$Path, [string]$OutputName, [string]$RatingKey, [int]$Width, [int]$Height)

    # Only current, local Plex artwork enters this card. ClearLogo candidates
    # can also use safe server-relative provider routes.
    if ($Path -notmatch '^/(?!/)[A-Za-z0-9_:/.-]+$' -or $Path -match '(^|/)\.\.?(?:/|$)') { return '' }
    if ($Path -match '\A/library/metadata/([^/]+)(?:/|$)' -and $Matches[1] -cne $RatingKey) { return '' }

    $bytes = $null
    if ($Width -gt 0) {
        $transcode = '/photo/:/transcode?width={0}&height={1}&minSize=1&format=jpeg&url={2}' -f $Width, $Height, [Uri]::EscapeDataString($Path)
        $bytes = Invoke-PickPlexRequest -Connection $Connection -Path $transcode -Accept 'image/jpeg' -MaximumBytes 8MB
    }
    $extension = Get-PickRasterExtension $bytes
    if ($extension -eq '') {
        $bytes = Invoke-PickPlexRequest -Connection $Connection -Path $Path -Accept 'image/*' -MaximumBytes 8MB
        $extension = Get-PickRasterExtension $bytes
    }
    if ($extension -eq '') { return '' }
    if ($Width -gt 0) { $OutputName = [IO.Path]::ChangeExtension($OutputName, $extension) }

    [IO.File]::WriteAllBytes((Join-Path $DesignMediaDir $OutputName), $bytes)
    return ('media/' + $OutputName)
}

function Get-ConfiguredPickOfTheWeek {
    $pick = Get-TautWeeklyLibraryObjectValue $Config 'PickOfTheWeek'
    $enabled = Get-TautWeeklyLibraryObjectValue $pick 'Enabled' $false
    if ($enabled -isnot [bool] -or -not $enabled) { return }

    $selection = Get-TautWeeklyLibraryObjectValue $pick 'Selection'
    foreach ($field in @('RatingKey','ServerId','SectionId','Type','Guid')) {
        $value = Get-TautWeeklyLibraryObjectValue $selection $field
        if ($value -isnot [string] -or $value -eq '' -or $value.Length -gt 512) { return }
    }
    if ($selection.RatingKey -cnotmatch '\A[0-9]{1,32}\z' -or
        $selection.SectionId -cnotmatch '\A[0-9]{1,32}\z' -or
        $selection.Type -cnotin @('movie', 'show')) { return }

    $heading = Get-BoundedCustomTextValue -Value (Get-TautWeeklyLibraryObjectValue $pick 'Heading') -MaximumLength 120 -AllowLineBreaks $false
    if ($heading -eq '') { $heading = 'Pick of the Week' }
    $stars = if ([string](Get-TautWeeklyLibraryObjectValue $pick 'Stars') -cmatch '\A[1-5]\z') { [int]$pick.Stars } else { 0 }
    $color = [string](Get-TautWeeklyLibraryObjectValue $pick 'StackedBorderColor' '#72aef7')
    if ($color -notmatch '\A#[0-9a-f]{6}\z') { $color = '#72aef7' }
    [int]$opacity = 34
    [int]$savedOpacity = 0
    if ([int]::TryParse([string](Get-TautWeeklyLibraryObjectValue $pick 'StackedBorderOpacity'), [ref]$savedOpacity)) {
        $opacity = [Math]::Max(0, [Math]::Min(100, $savedOpacity))
    }

    $showAutomatic = Get-TautWeeklyLibraryObjectValue $pick 'ShowAutomatic' $true
    return [PSCustomObject]@{
        Selection = $selection
        Heading = $heading
        Review = Get-BoundedCustomTextValue -Value (Get-TautWeeklyLibraryObjectValue $pick 'Review') -MaximumLength 2000 -AllowLineBreaks $true
        Stars = $stars
        ShowAutomatic = ($showAutomatic -isnot [bool] -or $showAutomatic)
        StackedBorderColor = $color
        StackedBorderOpacity = $opacity
    }
}

function Test-PickLibraryScope {
    param([object]$Selection, [switch]$Refresh)

    if (@(Get-IncludedLibraryQueryScopes -CurrentContent) -cnotcontains $Selection.SectionId) { return $false }
    $frozen = @($script:TautWeeklyFrozenLibraries | Where-Object { $_.section_id -ceq $Selection.SectionId })
    if ($frozen.Count -ne 1 -or $frozen[0].section_type -cne $Selection.Type -or
        ($frozen[0].server_id -ne '' -and $frozen[0].server_id -cne $Selection.ServerId)) {
        return $false
    }

    if ($Refresh) {
        $libraries = @(Get-TautWeeklyLibraryRoster -Query ${function:Invoke-TautulliApi})
        $eligible = @($libraries | Where-Object {
            $_.SectionId -ceq $Selection.SectionId -and $_.Selectable -and $_.Type -ceq $Selection.Type -and
            ($_.ServerId -eq '' -or $_.ServerId -ceq $Selection.ServerId)
        })
        if ($eligible.Count -ne 1) { return $false }
    }

    $identity = Invoke-TautulliApi -Command 'get_server_identity'
    return ((Get-OptionalStringProperty -InputObject $identity -Name 'machine_identifier') -ceq $Selection.ServerId)
}

function Initialize-PickOfTheWeek {
    $pick = Get-ConfiguredPickOfTheWeek
    if ($null -eq $pick) { return }

    try {
        $selection = $pick.Selection
        if (-not (Test-PickLibraryScope -Selection $selection)) { return }
        $connection = Get-PickPlexConnection
        if ($null -eq $connection -or (Get-PickPlexIdentity $connection) -cne $selection.ServerId) { return }
        $metadata = Get-PickPlexMetadata -Connection $connection -Selection $selection -IncludeDetails
        if ($null -eq $metadata) { return }

        $item = [PSCustomObject]@{
            RatingKey = $selection.RatingKey
            Type = $selection.Type
            MetadataGuid = $selection.Guid
            Title = $metadata.GetAttribute('title')
            Year = $metadata.GetAttribute('year')
            Summary = $metadata.GetAttribute('summary')
            DesignGenres = @($metadata.SelectNodes('./Genre') | ForEach-Object { $_.GetAttribute('tag') })
            DesignRtCritic = ''
            DesignRtCriticImage = ''
            DesignRtAudience = ''
            DesignRtAudienceImage = ''
            DesignImdbRating = ''
        }

        $ratings = @(foreach ($rating in $metadata.SelectNodes('./Rating')) {
            [PSCustomObject]@{ Image = $rating.GetAttribute('image'); Kind = $rating.GetAttribute('type'); Value = $rating.GetAttribute('value') }
        })
        $ratings += @(
            [PSCustomObject]@{ Image = $metadata.GetAttribute('ratingImage'); Kind = 'critic'; Value = $metadata.GetAttribute('rating') }
            [PSCustomObject]@{ Image = $metadata.GetAttribute('audienceRatingImage'); Kind = 'audience'; Value = $metadata.GetAttribute('audienceRating') }
        )

        foreach ($rating in $ratings) {
            if ($item.Type -eq 'show') {
                $providerRating = Get-DesignProviderRating -RatingImage $rating.Image -RatingValue $rating.Value
                if ($providerRating.Provider -eq 'IMDb') {
                    $item.DesignImdbRating = $providerRating.Value
                    break
                }
            }
            elseif ($rating.Image -like 'rottentomatoes://image.rating.*') {
                $percent = Convert-DesignRatingPercent $rating.Value
                if ($percent -eq '') { continue }
                if ($rating.Kind -eq 'critic' -and $item.DesignRtCritic -eq '') {
                    $item.DesignRtCritic = $percent
                    $item.DesignRtCriticImage = $rating.Image
                }
                if ($rating.Kind -eq 'audience' -and $item.DesignRtAudience -eq '') {
                    $item.DesignRtAudience = $percent
                    $item.DesignRtAudienceImage = $rating.Image
                }
            }
        }

        $key = $selection.RatingKey
        $posterPath = Get-PickPlexArtworkPath -Metadata $metadata -RatingKey $key
        $poster = Save-PickPlexImage -Connection $connection -Path $posterPath -RatingKey $key -OutputName "pick_poster_$key.jpg" -Width 360 -Height 540
        $backdrop = Get-PickPlexArtworkPath -Metadata $metadata -RatingKey $key -Backdrop
        $banner = Save-PickPlexImage -Connection $connection -Path $backdrop -RatingKey $key -OutputName "pick_banner_$key.jpg" -Width 1200 -Height 420
        $logo = (Get-DesignBestClearLogoAsset -RatingKey $key -PickConnection $connection).LogoSrc
        $pick | Add-Member -NotePropertyMembers @{
            Item = $item
            Art = [PSCustomObject]@{ PosterSrc = $poster; BannerSrc = $banner; LogoSrc = $logo }
        }
        return $pick
    }
    catch {
        Write-Log 'Pick of the Week could not be verified from the configured Plex server.' 'WARN'
    }
}

function Get-CurrentPickOfTheWeek {
    param([AllowNull()][object]$PreparedPick)

    if ($null -eq $PreparedPick) { return }
    $selection = $PreparedPick.Selection
    try {
        $connection = Get-PickPlexConnection
        if ($null -ne $connection -and (Test-PickLibraryScope -Selection $selection -Refresh) -and
            (Get-PickPlexIdentity $connection) -ceq $selection.ServerId -and
            (Get-PickPlexMetadata -Connection $connection -Selection $selection)) {
            return $PreparedPick
        }
    }
    catch { }
    Write-Log 'Pick of the Week is unavailable for this render.' 'WARN'
}

function Get-PickRecipientWatchedState {
    param([AllowNull()][object]$RecipientWatchedMovies)

    if ($null -eq $RecipientWatchedMovies) { return }
    # A reused Plex rating key cannot transfer a prior movie's Watched badge.
    return [PSCustomObject]@{ RatingKeys = @{}; MetadataGuids = $RecipientWatchedMovies.MetadataGuids }
}

function Get-PickOfTheWeekPlainText {
    param([AllowNull()][object]$Pick, [AllowNull()][object]$RecipientWatchedMovies)

    if ($null -eq $Pick) { return '' }
    $item = $Pick.Item
    $lines = [Collections.Generic.List[string]]::new()
    $watched = Get-RecipientWatchedPlainTextSuffix -Item $item -RecipientWatchedMovies (Get-PickRecipientWatchedState $RecipientWatchedMovies)
    $title = $item.Title
    if ($item.Year -ne '') { $title += " ($($item.Year))" }
    $lines.Add(('{0}: {1}{2}' -f $Pick.Heading, $title, $watched))
    $genre = Get-DesignGenreLine -Item $item
    if ($genre -ne '') { $lines.Add($genre) }
    if ($item.DesignRtCritic -ne '') { $lines.Add("Rotten Tomatoes critic: $($item.DesignRtCritic)%") }
    if ($item.DesignRtAudience -ne '') { $lines.Add("Rotten Tomatoes audience: $($item.DesignRtAudience)%") }
    if ($item.DesignImdbRating -ne '') { $lines.Add("IMDb: $($item.DesignImdbRating)") }
    if ($item.Summary -ne '') { $lines.Add($item.Summary) }
    if ($Pick.Stars -gt 0) { $lines.Add(('★' * $Pick.Stars) + ('☆' * (5 - $Pick.Stars))) }
    if ($Pick.Review -ne '') { $lines.Add($Pick.Review) }
    return ("`r`n" + ($lines -join "`r`n") + "`r`n")
}

function Get-NewsletterHeroArtworkHtml {
    param([AllowNull()][object]$Art, [string]$Title, [string]$ImageMode, [string]$CidPrefix)

    $banner = ''
    $desktopIdentity = '<div style="padding-top:5px;font-size:23px;line-height:1.2;color:#ffffff;font-weight:800;">' + $Title + '</div>'
    if ($null -ne $Art) {
        if ($Art.BannerSrc) {
            $source = if ($ImageMode -eq 'Email') { "cid:$($CidPrefix)_banner" } else { $Art.BannerSrc }
            $banner = '<img class="design-mobile-banner" src="' + (HtmlEncode $source) + '" alt="' + $Title + ' banner" style="display:block;width:100%;height:160px;object-fit:cover;border:0;">'
        }
        if ($Art.LogoSrc -and ($ImageMode -ne 'Email' -or [IO.Path]::GetExtension($Art.LogoSrc) -ieq '.png')) {
            $source = if ($ImageMode -eq 'Email') { "cid:$($CidPrefix)_logo" } else { $Art.LogoSrc }
            $desktopIdentity = @"
<div class="design-desktop-logo-wrap" style="padding-top:8px;">
  <img class="design-desktop-logo" src="$(HtmlEncode $source)" alt="$Title logo" style="display:block;max-width:280px;max-height:96px;width:auto;height:auto;border:0;">
</div>
"@
        }
    }
    return [PSCustomObject]@{ Banner = $banner; DesktopIdentity = $desktopIdentity }
}

function Get-PickOfTheWeekHtml {
    param(
        [AllowNull()][object]$Pick,
        [AllowNull()][object]$RecipientWatchedMovies,
        [bool]$Stacked,
        [string]$ImageMode,
        [string]$PreviewAssetBase
    )

    if ($null -eq $Pick) { return '' }
    $item = $Pick.Item
    $watched = Get-PickRecipientWatchedState $RecipientWatchedMovies
    $title = HtmlEncode $item.Title
    $mobileTitle = Get-RecipientWatchedTitleHtml -EncodedTitle $title -Item $item -RecipientWatchedMovies $watched -ImageMode $ImageMode -PreviewAssetBase $PreviewAssetBase
    $posterSrc = if ($ImageMode -eq 'Email' -and $Pick.Art.PosterSrc) { 'cid:pick_poster' } else { $Pick.Art.PosterSrc }
    $poster = Get-RecipientWatchedDesktopHeroPosterHtml -Item $item -RecipientWatchedMovies $watched -ImageMode $ImageMode -PreviewAssetBase $PreviewAssetBase -PosterSource $posterSrc -PosterAlt ($item.Title + ' poster')
    $artwork = Get-NewsletterHeroArtworkHtml -Art $Pick.Art -Title $title -ImageMode $ImageMode -CidPrefix 'pick'

    $borderStyle = '1px solid #e5a00d'
    if ($Stacked) {
        $opacity = [int]$Pick.StackedBorderOpacity
        $color = [string]$Pick.StackedBorderColor
        $alpha = ($opacity / 100.0).ToString('0.##', [Globalization.CultureInfo]::InvariantCulture)
        $red = [Convert]::ToInt32($color.Substring(1, 2), 16)
        $green = [Convert]::ToInt32($color.Substring(3, 2), 16)
        $blue = [Convert]::ToInt32($color.Substring(5, 2), 16)
        $borderStyle = "1px solid rgba($red,$green,$blue,$alpha)"
        if ($opacity -eq 0) { $borderStyle = '1px solid transparent' }
    }

    $clapperSrc = if ($ImageMode -eq 'Email') { 'cid:icon_pick_clapper' } else { "$PreviewAssetBase/pick-clapper.gif" }
    $heading = HtmlEncode $Pick.Heading
    $genre = Get-DesignGenreLine -Item $item
    $genreHtml = if ($genre -ne '') {
        '<div style="padding-top:4px;color:#969696;font-size:13px;font-weight:500;line-height:1.35;">' + (HtmlEncode $genre) + '</div>'
    }
    $meta = Get-DesignRatingLine -Item $item -ImageMode $ImageMode
    $metaHtml = if ($meta -ne '') {
        '<div style="padding-top:11px;font-size:12px;color:#e5a00d;font-weight:700;">' + $meta + '</div>'
    }
    $summaryHtml = if ($item.Summary -ne '') {
        '<div style="padding-top:10px;font-size:13px;line-height:1.45;color:#969696;">' + (HtmlEncode (Truncate-Text $item.Summary 150)) + '</div>'
    }

    $reviewRow = ''
    if ($Pick.Stars -gt 0 -or $Pick.Review -ne '') {
        $starsHtml = ''
        if ($Pick.Stars -gt 0) {
            $src = if ($ImageMode -eq 'Email') { 'cid:icon_pick_star' } else { "$PreviewAssetBase/pick-star.gif" }
            $filled = '<img src="' + (HtmlEncode $src) + '" width="22" height="22" alt="" style="display:inline-block;width:22px;height:22px;border:0;vertical-align:middle;margin-right:3px;">'
            $empty = '<span style="display:inline-block;width:22px;font-size:22px;line-height:22px;vertical-align:middle;margin-right:3px;">☆</span>'
            $starsHtml = '<div class="pick-stars" role="img" aria-label="Personal rating ' + $Pick.Stars + ' out of 5 stars" style="color:#e5a00d;">' +
                '<span aria-hidden="true">' + ($filled * $Pick.Stars) + ($empty * (5 - $Pick.Stars)) + '</span></div>'
        }
        $reviewHtml = if ($Pick.Review -ne '') {
            $review = (HtmlEncode $Pick.Review) -replace '\r\n?|\n', '<br>'
            $reviewPadding = if ($starsHtml -ne '') { 'padding-top:7px;' } else { '' }
            '<div class="pick-review" style="' + $reviewPadding + 'font-size:12px;line-height:1.65;color:#e1dfd9;overflow-wrap:anywhere;">' + $review + '</div>'
        }
        $reviewRow = @"
    <tr>
      <td colspan="2" style="padding:0 16px 16px;">
        $starsHtml
        $reviewHtml
      </td>
    </tr>
"@
    }

    $mobileBannerRow = if ($artwork.Banner -ne '') {
        '<tr><td colspan="2" style="padding:0;">' + $artwork.Banner + '</td></tr>'
    }
    return @"
<tr class="design-hot-desktop">
<td class="pad" style="padding:4px 20px 26px;">
  <table class="email-card pick-of-the-week" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#181818" style="background-color:#181818;border:$borderStyle;border-radius:10px;border-collapse:separate;">
    <tr>
      <td width="205" valign="top" style="padding:11px 0 16px 16px;">
        $poster
      </td>
      <td valign="top" style="padding:16px 20px;">
        <img src="$clapperSrc" width="42" height="42" alt="" style="display:block;width:42px;height:42px;border:0;">
        <div style="padding-top:8px;font-size:11px;color:#e5a00d;font-weight:800;letter-spacing:1.3px;overflow-wrap:anywhere;">$heading</div>
        $($artwork.DesktopIdentity)
        $genreHtml
        $metaHtml
        $summaryHtml
      </td>
    </tr>
    $reviewRow
  </table>
</td>
</tr>
<tr class="design-hot-mobile" style="display:none;">
<td class="pad" style="padding:4px 12px 26px;">
  <table class="email-card pick-of-the-week" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#181818" style="background-color:#181818;border:$borderStyle;border-radius:10px;border-collapse:separate;overflow:hidden;">
    <tr>
      <td width="50" valign="middle" style="width:50px;padding:8px 0 8px 12px;"><img src="$clapperSrc" width="34" height="34" alt="" style="display:block;width:34px;height:34px;border:0;"></td>
      <td valign="middle" style="padding:8px 16px 8px 0;font-size:11px;color:#e5a00d;font-weight:800;letter-spacing:1.3px;overflow-wrap:anywhere;">$heading</td>
    </tr>
    $mobileBannerRow
    <tr>
      <td colspan="2" style="padding:16px 16px;">
        <div style="font-size:23px;line-height:1.2;color:#ffffff;font-weight:800;text-align:left;">$mobileTitle</div>
        $genreHtml
        $metaHtml
        $summaryHtml
      </td>
    </tr>
    $reviewRow
  </table>
</td>
</tr>
"@
}
