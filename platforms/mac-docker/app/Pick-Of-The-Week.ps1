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
    param([object]$Connection, [string]$Path, [string]$Accept, [int]$MaximumBytes = 1MB, [hashtable]$Paging, [ref]$Status)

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
            if ($null -ne $Status) { $Status.Value = [int]$response.StatusCode }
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
    $elements = if ($IncludeDetails) { 'Rating,Image' } else { 'Rating' }
    $xml = Get-PickPlexXml -Connection $Connection -Path ($path + '?includeOptionalElements=' + $elements)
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
    if ($Bytes[0] -eq 255 -and $Bytes[1] -eq 216 -and $Bytes[2] -eq 255 -and
        $Bytes[$Bytes.Length - 2] -eq 255 -and $Bytes[$Bytes.Length - 1] -eq 217) { return '.jpg' }
    if ([BitConverter]::ToString($Bytes, 0, 8) -ceq '89-50-4E-47-0D-0A-1A-0A' -and
        (Test-PickCompletePng $Bytes)) { return '.png' }
    return ''
}

function Get-PickImageMediaType {
    param([string]$Path)

    if ([IO.Path]::GetExtension($Path) -ceq '.png') { return 'image/png' }
    return 'image/jpeg'
}

function Test-PickCompletePng {
    param([byte[]]$Bytes)

    # Signature is checked by Get-PickRasterExtension. Require the header,
    # image data, and final trailer before using the image.
    if ($Bytes.Length -lt 57 -or [BitConverter]::ToString($Bytes, 8, 8) -cne '00-00-00-0D-49-48-44-52' -or
        [BitConverter]::ToUInt32($Bytes, 16) -eq 0 -or [BitConverter]::ToUInt32($Bytes, 20) -eq 0) { return $false }

    $offset = 8
    $hasData = $false
    while ($offset -le $Bytes.Length - 12) {
        $length = 16777216L * $Bytes[$offset] + 65536L * $Bytes[$offset + 1] + 256L * $Bytes[$offset + 2] + $Bytes[$offset + 3]
        if ($length -gt $Bytes.Length - $offset - 12) { return $false }
        $kind = [Text.Encoding]::ASCII.GetString($Bytes, $offset + 4, 4)
        $offset += 12 + [int]$length
        if ($kind -ceq 'IEND') { return ($hasData -and $length -eq 0 -and $offset -eq $Bytes.Length) }
        if ($kind -ceq 'IDAT' -and $length -gt 0) { $hasData = $true }
    }
    return $false
}

function Resolve-PickPlexArtworkPath {
    param([string]$Path, [string]$RatingKey, [ValidateSet('art', 'thumb', 'banner', 'clearLogo')][string]$Field)

    if ($RatingKey -cnotmatch '\A[0-9]{1,32}\z' -or $Path.Length -gt 1024) { return }
    $prefix = [regex]::Escape("/library/metadata/$RatingKey/")
    $route = if ($Field -ceq 'clearLogo') { 'clearLogos?' } else { [regex]::Escape($Field) }
    if ($Path -cmatch ('\A' + $prefix + $route + '(?:/[0-9]{1,32})?\z')) { return $Path }

    # Plex can address provider artwork inside the verified item's metadata
    # bundle. Decode only the single url value and rebuild the request.
    $bundle = switch ($Field) {
        'art' { 'art' }
        'thumb' { 'posters' }
        'banner' { 'banners' }
        'clearLogo' { 'clearLogos' }
    }
    if ($Path -cnotmatch ('\A' + $prefix + 'file\?url=([A-Za-z0-9%:/._-]+)\z')) { return }
    $asset = [Uri]::UnescapeDataString($Matches[1])
    if ($asset -cmatch ('\Ametadata://' + $bundle + '/[A-Za-z0-9][A-Za-z0-9._-]{0,199}\z')) {
        return "/library/metadata/$RatingKey/file?url=" + [Uri]::EscapeDataString($asset)
    }
}

function Get-PickPlexArtworkPaths {
    param([Xml.XmlElement]$Metadata, [string]$RatingKey, [string]$Field)

    $imageType = switch ($Field) {
        'art' { 'background' }
        'thumb' { 'coverPoster' }
        default { $Field }
    }
    $currentPath = $Metadata.GetAttribute($Field)
    $paths = @($currentPath) + @($Metadata.SelectNodes('./Image') | Where-Object { $_.GetAttribute('type') -ceq $imageType } |
        ForEach-Object { $_.GetAttribute('url') })
    $verified = @(foreach ($path in $paths) {
        Resolve-PickPlexArtworkPath -Path $path -RatingKey $RatingKey -Field $Field
    })
    $claim = [regex]::Match($currentPath, '\A/library/metadata/([^/]+)(?:/|$)')
    if ($Field -ceq 'thumb' -and ($currentPath -or $verified.Count -gt 0) -and
        (-not $claim.Success -or $claim.Groups[1].Value -ceq $RatingKey)) {
        $verified += "/library/metadata/$RatingKey/thumb"
    }
    $verified | Select-Object -Unique -First 3
}

function Get-PickPlexSelectedLogo {
    param([object]$Connection, [Xml.XmlElement]$Metadata, [string]$RatingKey, [string]$OutputName, [ref]$SelectedIsLocal)

    $attempted = @(Get-PickPlexArtworkPaths -Metadata $Metadata -RatingKey $RatingKey -Field 'clearLogo')
    $selected = $Metadata.SelectSingleNode("./Image[@type='clearLogo']")
    $selectedPath = if ($null -ne $selected) {
        Resolve-PickPlexArtworkPath -Path $selected.GetAttribute('url') -RatingKey $RatingKey -Field 'clearLogo'
    }
    foreach ($path in $attempted) {
        $confirmed = $false
        $logo = Save-PickPlexImage -Connection $Connection -Path $path -OutputName $OutputName -RequirePng -ConfirmedLocal ([ref]$confirmed)
        if ($confirmed -and $path -ceq $selectedPath) { $SelectedIsLocal.Value = $true }
        if ($logo) { return $logo }
    }

    # Some PMS versions return the selected clearLogo only from the item image list.
    try { $images = Get-PickPlexXml -Connection $Connection -Path ("/library/metadata/$RatingKey/images") }
    catch { return '' }
    if ($null -eq $images -or $images.DocumentElement.Name -cne 'MediaContainer') { return '' }
    $paths = @(Get-PickPlexArtworkPaths -Metadata $images.DocumentElement -RatingKey $RatingKey -Field 'clearLogo' |
        Where-Object { $_ -cnotin $attempted })
    foreach ($path in $paths) {
        $logo = Save-PickPlexImage -Connection $Connection -Path $path -OutputName $OutputName -RequirePng
        if ($logo) { return $logo }
    }
    return ''
}

function Save-PickPlexImage {
    param([object]$Connection, [string]$Path, [string]$OutputName, [switch]$RequirePng, [ref]$ConfirmedLocal)

    # Only pass paths resolved by Resolve-PickPlexArtworkPath. Fetch natively
    # since Plex's photo transcoder can follow an artwork route's redirect.
    $bytes = Invoke-PickPlexRequest -Connection $Connection -Path $Path -Accept 'image/*' -MaximumBytes 8MB
    if ($null -ne $ConfirmedLocal) { $ConfirmedLocal.Value = [bool](Get-PickRasterExtension $bytes) }
    return (Save-PickRasterBytes -Bytes $bytes -OutputName $OutputName -RequirePng:$RequirePng)
}

function Save-PickRasterBytes {
    param([AllowNull()][byte[]]$Bytes, [string]$OutputName, [switch]$RequirePng)

    $extension = Get-PickRasterExtension $Bytes
    if ($extension -eq '' -or ($RequirePng -and $extension -cne '.png')) { return '' }
    $OutputName = [IO.Path]::ChangeExtension($OutputName, $extension)
    [IO.File]::WriteAllBytes((Join-Path $DesignMediaDir $OutputName), $Bytes)
    return ('media/' + $OutputName)
}

function Get-VerifiedPickProxyRendition {
    param([string]$Path, [string]$OutputName)

    if ((Get-Item -LiteralPath $Path).Length -gt 8MB) { return }
    $bytes = [IO.File]::ReadAllBytes($Path)
    $extension = Get-PickRasterExtension $bytes
    if (-not $extension) { return }

    if (-not $script:TautWeeklyPickArtFallbackHash) {
        $probe = Join-Path $DesignMediaDir 'pick_default_art_probe.png'
        try {
            $uri = Build-TautulliUri -Command 'pms_image_proxy' -Parameters @{ fallback = 'art' }
            Invoke-WebRequest -Uri $uri -Headers @{ 'X-Api-Key' = [string]$Config.ApiKey } -MaximumRedirection 0 `
                -OutFile $probe -TimeoutSec 15 | Out-Null
            if (Test-Path -LiteralPath $probe -PathType Leaf) { $script:TautWeeklyPickArtFallbackHash = Get-FileSha256 -Path $probe }
        }
        catch { }
        finally { Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue }
    }
    if ($script:TautWeeklyPickArtFallbackHash) {
        if ((Get-FileSha256 -Path $Path) -eq $script:TautWeeklyPickArtFallbackHash) { return }
    }
    elseif ($extension -ceq '.png') { return }

    $resolved = Save-PickRasterBytes -Bytes $bytes -OutputName $OutputName
    if ($resolved -cne ('media/' + $OutputName)) { Remove-Item -LiteralPath $Path -Force }
    return $resolved
}

function Get-VerifiedPickPoster {
    param([object]$Connection, [Xml.XmlElement]$Metadata, [object]$Item, [bool]$TrustProxy)

    $key = $Item.RatingKey
    $name = "pick_poster_$key.jpg"
    $paths = @(Get-PickPlexArtworkPaths -Metadata $Metadata -RatingKey $key -Field 'thumb')
    $canonical = "/library/metadata/$key/thumb"
    $allowProxy = $false
    $native = ''
    $checkedCanonical = $TrustProxy -and $canonical -cin $paths
    if ($checkedCanonical) {
        $status = 0
        $bytes = Invoke-PickPlexRequest -Connection $Connection -Path $canonical -Accept 'image/*' -MaximumBytes 8MB -Status ([ref]$status)
        $native = Save-PickRasterBytes -Bytes $bytes -OutputName $name
        # Some Plex routes require the timestamp that they advertise in item
        # metadata. A missing alias can use that proof, a redirect cannot.
        $allowProxy = $native -or $status -eq 404
    }
    if (-not $native) {
        foreach ($path in $paths) {
            if ($checkedCanonical -and $path -ceq $canonical) { continue }
            $native = Save-PickPlexImage -Connection $Connection -Path $path -OutputName $name
            if ($native) { break }
        }
    }
    if ($allowProxy -and $native) {
        $live = $false
        $proxy = Get-PosterPath -RatingKey $key -MetadataGuid $Item.MetadataGuid -MediaType $Item.Type `
            -MatchTitle $Item.Title -MatchYear $Item.Year -LivePlexPoster ([ref]$live) -LiveOnly
        if ($proxy -and (Get-Item -LiteralPath $proxy).Length -le 8MB) {
            $asset = Save-PickRasterBytes -Bytes ([IO.File]::ReadAllBytes($proxy)) -OutputName $name
            if ($asset) { return $asset }
        }
    }
    return $native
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
    $savedColor = $pick.PSObject.Properties['StackedBorderColor']
    $color = if ($null -ne $savedColor -and $savedColor.Value -is [string]) { $savedColor.Value.Trim() } else { '' }
    if ($color -notmatch '\A#[0-9a-f]{6}\z') { $color = '#E5A00D' }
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

        $art = Get-DesignHeroAssets -HotRelease @{ Item = $item } -PickConnection $connection -PickSelection $selection -PickMetadata $metadata
        $pick | Add-Member -NotePropertyMembers @{
            Item = $item
            Art = $art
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

function Get-PickOfTheWeekFooterHtml {
    param([object]$Pick, [string]$ImageMode, [string]$PreviewAssetBase)

    $starsHtml = ''
    if ($Pick.Stars -gt 0) {
        $src = if ($ImageMode -eq 'Email') { 'cid:icon_pick_star' } else { "$PreviewAssetBase/pick-star.gif" }
        $filled = '<img src="' + (HtmlEncode $src) + '" width="22" height="22" alt="" style="display:inline-block;width:22px;height:22px;border:0;vertical-align:middle;margin-right:3px;">'
        $empty = '<span class="pick-star-empty" style="display:inline-block;width:22px;font-size:22px;line-height:22px;vertical-align:middle;margin-right:3px;">☆</span>'
        $starsHtml = '<div class="pick-stars" role="img" aria-label="Personal rating ' + $Pick.Stars + ' out of 5 stars" style="color:#e5a00d;">' +
            '<span aria-hidden="true">' + ($filled * $Pick.Stars) + ($empty * (5 - $Pick.Stars)) + '</span></div>'
    }

    $reviewHtml = ''
    if ($Pick.Review -ne '') {
        $review = (HtmlEncode $Pick.Review) -replace '\r\n?|\n', '<br>'
        $reviewPadding = if ($starsHtml -ne '') { 'padding-top:7px;' } else { '' }
        $reviewHtml = '<div class="pick-review" style="' + $reviewPadding + 'font-size:12px;line-height:1.65;color:#e1dfd9;overflow-wrap:anywhere;">' + $review + '</div>'
    }
    return ($starsHtml + $reviewHtml)
}

function Get-NewsletterHeroHtml {
    param(
        [object]$Item,
        [AllowNull()][object]$Art,
        [AllowNull()][object]$RecipientWatchedMovies,
        [string]$PosterSource,
        [string]$Heading,
        [string]$IconSrc,
        [string]$IconAlt,
        [string]$BorderAccent,
        [string]$ImageMode,
        [string]$PreviewAssetBase,
        [string]$Status,
        [AllowNull()][object]$Pick = $null
    )

    $isPick = ($null -ne $Pick)
    $title = HtmlEncode $Item.Title
    $headingHtml = HtmlEncode $Heading.ToUpperInvariant()
    $icon = HtmlEncode $IconSrc
    $iconLabel = HtmlEncode $IconAlt
    $mobileTitle = Get-RecipientWatchedTitleHtml -EncodedTitle $title -Item $Item -RecipientWatchedMovies $RecipientWatchedMovies -ImageMode $ImageMode -PreviewAssetBase $PreviewAssetBase
    $poster = Get-RecipientWatchedDesktopHeroPosterHtml -Item $Item -RecipientWatchedMovies $RecipientWatchedMovies -ImageMode $ImageMode -PreviewAssetBase $PreviewAssetBase -PosterSource $PosterSource -PosterAlt ($Item.Title + ' poster')
    $posterTopPadding = if ($PosterSource -and (Test-RecipientHasWatchedMovie -Item $Item -RecipientWatchedMovies $RecipientWatchedMovies)) { 11 } else { 16 }
    $cidPrefix = if ($isPick) { 'pick' } else { 'hero' }
    $artwork = Get-NewsletterHeroArtworkHtml -Art $Art -Title $title -ImageMode $ImageMode -CidPrefix $cidPrefix

    $meta = Get-DesignRatingLine -Item $Item -ImageMode $ImageMode
    if (-not $isPick -and [string]$Item.Type -eq 'show' -and $Item.EpisodeCount -gt 0) {
        $episodes = if ($Item.EpisodeCount -eq 1) { '1 new episode' } else { "$($Item.EpisodeCount) new episodes" }
        $meta = if ([string]::IsNullOrWhiteSpace($meta)) { $episodes } else { "$meta  $episodes" }
    }

    $genreHtml = ''
    $metaDesktopTop = 8
    $metaMobileTop = 7
    if ($isPick -or [string]$Item.Type -eq 'movie') {
        $genre = Get-DesignGenreLine -Item $Item
        if (-not [string]::IsNullOrWhiteSpace($genre)) {
            $genreHtml = '<div style="padding-top:4px;color:#969696;font-size:13px;font-weight:500;line-height:1.35;text-align:left;">' + (HtmlEncode $genre) + '</div>'
            $metaDesktopTop = 11
            $metaMobileTop = 11
        }
    }

    $summary = Truncate-Text ([string]$Item.Summary) 150
    $summaryText = if ([string]::IsNullOrWhiteSpace($summary)) { '&nbsp;' } else { HtmlEncode $summary }
    $cardClass = if ($isPick) { 'email-card pick-of-the-week' } else { 'email-card' }
    $captionLine = if ($isPick) { 'line-height:1.35;overflow-wrap:anywhere;' } else { 'line-height:34px;white-space:nowrap;' }

    $desktopStatus = ''
    $mobileStatus = ''
    if ($Status) {
        $statusHtml = HtmlEncode $Status
        $desktopStatus = @"
          <tr>
            <td valign="bottom" style="padding-top:12px;font-size:12px;line-height:1.4;color:#e5a00d;">
              $statusHtml
            </td>
          </tr>
"@
        $mobileStatus = '<div style="padding-top:22px;font-size:12px;line-height:1.4;color:#e5a00d;">' + $statusHtml + '</div>'
    }

    $mobileBanner = ''
    if ($artwork.Banner) {
        $mobileBanner = @"
    <tr>
      <td style="padding:0;">
        <div class="design-mobile-banner-wrap" style="position:relative;overflow:hidden;">
          $($artwork.Banner)
        </div>
      </td>
    </tr>
"@
    }

    $desktopFooter = ''
    $mobileFooter = ''
    if ($isPick) {
        $footer = Get-PickOfTheWeekFooterHtml -Pick $Pick -ImageMode $ImageMode -PreviewAssetBase $PreviewAssetBase
        if ($footer) {
            $footerCell = ' bgcolor="#211e18" style="border-top:1px solid ' + $BorderAccent +
                ';padding:12px 16px 16px;background-color:#211e18;background-image:linear-gradient(110deg,#231f17,#1a1a18);border-radius:0 0 9px 9px;">' + $footer + '</td></tr>'
            $desktopFooter = '<tr><td class="pick-reading" colspan="2"' + $footerCell
            $mobileFooter = '<tr><td class="pick-reading"' + $footerCell
        }
    }

    return @"
<tr class="design-hot-desktop">
<td class="pad" style="padding:4px 20px 26px;">
  <table class="$cardClass" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#181818" style="background-color:#181818;border:1px solid $BorderAccent;border-radius:10px;border-collapse:separate;">
    <tr>
      <td width="205" valign="top" style="padding:${posterTopPadding}px 0 16px 16px;">
        $poster
      </td>
      <td valign="top" style="padding:16px 20px;">
        <table width="100%" height="270" cellspacing="0" cellpadding="0" border="0" style="width:100%;height:270px;">
          <tr>
            <td valign="top">
              <img src="$icon" width="42" height="42" alt="$iconLabel" style="display:block;width:42px;height:42px;border:0;">
              <div style="padding-top:8px;font-size:11px;color:#e5a00d;font-weight:800;letter-spacing:1.3px;overflow-wrap:anywhere;">$headingHtml</div>
              $($artwork.DesktopIdentity)
              $genreHtml
              <div style="padding-top:${metaDesktopTop}px;font-size:12px;color:#e5a00d;font-weight:700;">$meta</div>
              <div style="padding-top:10px;font-size:13px;line-height:1.45;color:#969696;">$summaryText</div>
            </td>
          </tr>
          $desktopStatus
        </table>
      </td>
    </tr>
    $desktopFooter
  </table>
</td>
</tr>
<tr class="design-hot-mobile" style="display:none;">
<td class="pad" style="padding:4px 12px 15px;">
  <table class="design-hero-caption" cellspacing="0" cellpadding="0" border="0">
    <tr>
      <td valign="middle" style="padding-right:9px;">
        <img src="$icon" width="34" height="34" alt="$iconLabel" style="display:block;width:34px;height:34px;border:0;">
      </td>
      <td valign="middle" style="font-size:11px;color:#e5a00d;font-weight:800;letter-spacing:1.3px;$captionLine">
        $headingHtml
      </td>
    </tr>
  </table>
</td>
</tr>

<tr class="design-hot-mobile" style="display:none;">
<td class="pad" style="padding:0 12px 26px;">
  <table class="$cardClass" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#181818" style="background-color:#181818;border:1px solid $BorderAccent;border-radius:10px;border-collapse:separate;overflow:hidden;">
    $mobileBanner
    <tr>
      <td style="padding:16px 18px 20px;">
        <div style="font-size:23px;line-height:1.2;color:#ffffff;font-weight:800;text-align:left;">$mobileTitle</div>
        $genreHtml
        <div style="padding-top:${metaMobileTop}px;font-size:12px;color:#e5a00d;font-weight:700;">$meta</div>
        <div style="padding-top:14px;font-size:13px;line-height:1.5;color:#969696;">$summaryText</div>
        $mobileStatus
      </td>
    </tr>
    $mobileFooter
  </table>
</td>
</tr>
"@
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
    $watched = Get-PickRecipientWatchedState $RecipientWatchedMovies
    $poster = if ($ImageMode -eq 'Email' -and $Pick.Art.PosterSrc) { 'cid:pick_poster' } else { $Pick.Art.PosterSrc }
    $accent = '#e5a00d'
    if ($Stacked) {
        $opacity = [int]$Pick.StackedBorderOpacity
        $color = [string]$Pick.StackedBorderColor
        $alpha = ($opacity / 100.0).ToString('0.##', [Globalization.CultureInfo]::InvariantCulture)
        $red = [Convert]::ToInt32($color.Substring(1, 2), 16)
        $green = [Convert]::ToInt32($color.Substring(3, 2), 16)
        $blue = [Convert]::ToInt32($color.Substring(5, 2), 16)
        $accent = if ($opacity -eq 0) { 'transparent' } else { "rgba($red,$green,$blue,$alpha)" }
    }

    $clapper = if ($ImageMode -eq 'Email') { 'cid:icon_pick_clapper' } else { "$PreviewAssetBase/pick-clapper.gif" }
    return (Get-NewsletterHeroHtml -Item $Pick.Item -Art $Pick.Art -RecipientWatchedMovies $watched `
        -PosterSource $poster -Heading $Pick.Heading -IconSrc $clapper -BorderAccent $accent `
        -ImageMode $ImageMode -PreviewAssetBase $PreviewAssetBase -Pick $Pick)
}
