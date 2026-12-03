# Third-party notices

## Bundled artwork

Original TautWeekly logos, package artwork, images, and animations are
distributed under the repository's [MIT License](LICENSE).

The Seerr title animation uses the [Seerr project logo](https://github.com/seerr-team/seerr/blob/e460211e0f6e0bd43e2a5cd429d46267321a216f/public/os_icon.svg).
The source logo is covered by the [Seerr MIT License](https://github.com/seerr-team/seerr/blob/e460211e0f6e0bd43e2a5cd429d46267321a216f/LICENSE),
Copyright © 2020 sct. The MIT terms are included in [LICENSE](LICENSE).

The Windows asset-repair helper retrieves the canonical custom movie and TV
animations from this repository rather than from an external artwork project.

The Custom Text Card title animations Celebrate, Construction, Rocket, Tickets,
Warning, Alert, Action, and Birthday use artwork from
[Google's Animated Noto Emoji catalog](https://googlefonts.github.io/noto-emoji-animation/),
licensed under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/).
TautWeekly resized and optimized the GIFs and re-encoded selected copies as
lossless WebP for the Manager and public GUI Preview.

## Simple Icons platform glyphs

TautWeekly locally bundles selected platform glyphs derived from
[Simple Icons 9.21.0](https://github.com/simple-icons/simple-icons/tree/9.21.0)
(commit `8bd8eeff7defd454663af90af5f181b0ff9d70c8`). The original SVG path
geometry is rendered as transparent, TautWeekly-gold PNG artwork for reliable
email-client display. Newsletters embed the PNG selected from recipient-scoped
Tautulli history; they do not request these images from a remote service.

Simple Icons is dedicated to the public domain under the
[CC0 1.0 Universal license](https://github.com/simple-icons/simple-icons/blob/9.21.0/LICENSE.md).
Platform and product marks remain the property of their respective owners. Their
use identifies the reported playback platform and does not imply sponsorship,
endorsement, or affiliation.

## Google Material Symbols

The TautWeekly Manager locally embeds selected SVG path data from
[Google Material Symbols](https://github.com/google/material-design-icons).
The paths are compiled into the local Manager interface; the application does
not load Google Fonts or contact Google at runtime.

Material Symbols are Copyright Google LLC and are licensed under the
[Apache License, Version 2.0](https://github.com/google/material-design-icons/blob/master/LICENSE).
Google's official Material Symbols guide and repository permit use and
modification of the SVG assets under that license. No endorsement by Google is
implied.

## Homarr Labs Dashboard Icons

The TautWeekly Manager locally embeds optimized path geometry from the
[Tailscale light icon](https://github.com/homarr-labs/dashboard-icons/blob/1cdb6d737c3623705109fb8f4aee890adab58d3b/svg/tailscale-light.svg)
in Homarr Labs Dashboard Icons (commit
`1cdb6d737c3623705109fb8f4aee890adab58d3b`). The local copy removes SVG
editor metadata and uses Manager-controlled state colors; it is never fetched
from a CDN at runtime. Tailscale's mark remains the property of Tailscale Inc.,
and its use identifies the optional integration without implying endorsement.

Homarr Labs Dashboard Icons is licensed under the
[Apache License, Version 2.0](https://github.com/homarr-labs/dashboard-icons/blob/1cdb6d737c3623705109fb8f4aee890adab58d3b/LICENSE).

The bundled Seerr body emoji is a resized copy of
[Seerr PNG](https://github.com/homarr-labs/dashboard-icons/blob/98408cbab42651eca7dc346a0dea8d6527229559/png/seerr.png)
from Homarr Labs Dashboard Icons, distributed under the
[Apache License, Version 2.0](https://github.com/homarr-labs/dashboard-icons/blob/98408cbab42651eca7dc346a0dea8d6527229559/LICENSE).

## Custom Text Card editor

The Manager and GUI Preview serve byte-identical browser builds from these
pinned npm packages. Each entry lists the SHA-256 of the bundled JavaScript.

| Package | Bundled browser asset | SHA-256 |
| --- | --- | --- |
| [Squire 2.4.11](https://www.npmjs.com/package/squire-rte/v/2.4.11) | `squire-2.4.11.min.js` (upstream `dist/squire.js`) | `c0d71ca85c640d2b4ed889b9188cd8ec203c2c7f36ff41a59503bd991ec457cc` |
| [DOMPurify 3.5.0](https://www.npmjs.com/package/dompurify/v/3.5.0) | `dompurify-3.5.0.min.js` (upstream `dist/purify.min.js`) | `f69a46022ab1f53e969c8ebbca98172c8995785a9b3be72ea4a12d25b1a1bf67` |
| [js-sha256 0.11.1](https://www.npmjs.com/package/js-sha256/v/0.11.1) | `sha256-0.11.1.min.js` (from upstream `build/sha256.min.js`) | `b0c3db7bc8b83fac1a608b85a7eba3a55fef5d9dcfa6c2fd4d040944640f5a47` |

The bundled js-sha256 build removes the author contact address from its
comment header. The unchanged upstream SHA-256 is
`4b53da9acab6a5d4010107be2025002fe1a22da64804dd5200b46895cb899219`.

DOMPurify is Copyright Cure53 and other contributors. TautWeekly distributes
it under the Apache License, Version 2.0, reproduced below. The included build
also carries the upstream dual-license notice.

The Unicode emoji catalog uses the standard tags from the
[GerHobbelt emoji list](https://gist.github.com/GerHobbelt/b9b87a2257ddd5251a45628d61385717)
and the corresponding Unicode sequences and descriptions from
[GitHub gemoji](https://github.com/github/gemoji/tree/ee6e06c648e85d601756b573d356327d4e51031d).
The catalog excludes the list's GitHub-hosted, image-only custom icons. The
development generator pins both source files and verifies their checksums.

### Squire, js-sha256, and gemoji MIT License

    Squire Copyright © 2011–2023 by Neil Jenkins
    js-sha256 Copyright (c) 2014-2025 Chen, Yi-Cyuan
    gemoji Copyright (c) 2019 GitHub, Inc.

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to
    deal in the Software without restriction, including without limitation the
    rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
    sell copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in
    all copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
    FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
    IN THE SOFTWARE.

### Apache License, Version 2.0

    Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

    TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

    1. Definitions.

       "License" shall mean the terms and conditions for use, reproduction,
       and distribution as defined by Sections 1 through 9 of this document.

       "Licensor" shall mean the copyright owner or entity authorized by
       the copyright owner that is granting the License.

       "Legal Entity" shall mean the union of the acting entity and all
       other entities that control, are controlled by, or are under common
       control with that entity. For the purposes of this definition,
       "control" means (i) the power, direct or indirect, to cause the
       direction or management of such entity, whether by contract or
       otherwise, or (ii) ownership of fifty percent (50%) or more of the
       outstanding shares, or (iii) beneficial ownership of such entity.

       "You" (or "Your") shall mean an individual or Legal Entity
       exercising permissions granted by this License.

       "Source" form shall mean the preferred form for making modifications,
       including but not limited to software source code, documentation
       source, and configuration files.

       "Object" form shall mean any form resulting from mechanical
       transformation or translation of a Source form, including but
       not limited to compiled object code, generated documentation,
       and conversions to other media types.

       "Work" shall mean the work of authorship, whether in Source or
       Object form, made available under the License, as indicated by a
       copyright notice that is included in or attached to the work
       (an example is provided in the Appendix below).

       "Derivative Works" shall mean any work, whether in Source or Object
       form, that is based on (or derived from) the Work and for which the
       editorial revisions, annotations, elaborations, or other modifications
       represent, as a whole, an original work of authorship. For the purposes
       of this License, Derivative Works shall not include works that remain
       separable from, or merely link (or bind by name) to the interfaces of,
       the Work and Derivative Works thereof.

       "Contribution" shall mean any work of authorship, including
       the original version of the Work and any modifications or additions
       to that Work or Derivative Works thereof, that is intentionally
       submitted to Licensor for inclusion in the Work by the copyright owner
       or by an individual or Legal Entity authorized to submit on behalf of
       the copyright owner. For the purposes of this definition, "submitted"
       means any form of electronic, verbal, or written communication sent
       to the Licensor or its representatives, including but not limited to
       communication on electronic mailing lists, source code control systems,
       and issue tracking systems that are managed by, or on behalf of, the
       Licensor for the purpose of discussing and improving the Work, but
       excluding communication that is conspicuously marked or otherwise
       designated in writing by the copyright owner as "Not a Contribution."

       "Contributor" shall mean Licensor and any individual or Legal Entity
       on behalf of whom a Contribution has been received by Licensor and
       subsequently incorporated within the Work.

    2. Grant of Copyright License. Subject to the terms and conditions of
       this License, each Contributor hereby grants to You a perpetual,
       worldwide, non-exclusive, no-charge, royalty-free, irrevocable
       copyright license to reproduce, prepare Derivative Works of,
       publicly display, publicly perform, sublicense, and distribute the
       Work and such Derivative Works in Source or Object form.

    3. Grant of Patent License. Subject to the terms and conditions of
       this License, each Contributor hereby grants to You a perpetual,
       worldwide, non-exclusive, no-charge, royalty-free, irrevocable
       (except as stated in this section) patent license to make, have made,
       use, offer to sell, sell, import, and otherwise transfer the Work,
       where such license applies only to those patent claims licensable
       by such Contributor that are necessarily infringed by their
       Contribution(s) alone or by combination of their Contribution(s)
       with the Work to which such Contribution(s) was submitted. If You
       institute patent litigation against any entity (including a
       cross-claim or counterclaim in a lawsuit) alleging that the Work
       or a Contribution incorporated within the Work constitutes direct
       or contributory patent infringement, then any patent licenses
       granted to You under this License for that Work shall terminate
       as of the date such litigation is filed.

    4. Redistribution. You may reproduce and distribute copies of the
       Work or Derivative Works thereof in any medium, with or without
       modifications, and in Source or Object form, provided that You
       meet the following conditions:

       (a) You must give any other recipients of the Work or
           Derivative Works a copy of this License; and

       (b) You must cause any modified files to carry prominent notices
           stating that You changed the files; and

       (c) You must retain, in the Source form of any Derivative Works
           that You distribute, all copyright, patent, trademark, and
           attribution notices from the Source form of the Work,
           excluding those notices that do not pertain to any part of
           the Derivative Works; and

       (d) If the Work includes a "NOTICE" text file as part of its
           distribution, then any Derivative Works that You distribute must
           include a readable copy of the attribution notices contained
           within such NOTICE file, excluding those notices that do not
           pertain to any part of the Derivative Works, in at least one
           of the following places: within a NOTICE text file distributed
           as part of the Derivative Works; within the Source form or
           documentation, if provided along with the Derivative Works; or,
           within a display generated by the Derivative Works, if and
           wherever such third-party notices normally appear. The contents
           of the NOTICE file are for informational purposes only and
           do not modify the License. You may add Your own attribution
           notices within Derivative Works that You distribute, alongside
           or as an addendum to the NOTICE text from the Work, provided
           that such additional attribution notices cannot be construed
           as modifying the License.

       You may add Your own copyright statement to Your modifications and
       may provide additional or different license terms and conditions
       for use, reproduction, or distribution of Your modifications, or
       for any such Derivative Works as a whole, provided Your use,
       reproduction, and distribution of the Work otherwise complies with
       the conditions stated in this License.

    5. Submission of Contributions. Unless You explicitly state otherwise,
       any Contribution intentionally submitted for inclusion in the Work
       by You to the Licensor shall be under the terms and conditions of
       this License, without any additional terms or conditions.
       Notwithstanding the above, nothing herein shall supersede or modify
       the terms of any separate license agreement you may have executed
       with Licensor regarding such Contributions.

    6. Trademarks. This License does not grant permission to use the trade
       names, trademarks, service marks, or product names of the Licensor,
       except as required for reasonable and customary use in describing the
       origin of the Work and reproducing the content of the NOTICE file.

    7. Disclaimer of Warranty. Unless required by applicable law or
       agreed to in writing, Licensor provides the Work (and each
       Contributor provides its Contributions) on an "AS IS" BASIS,
       WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
       implied, including, without limitation, any warranties or conditions
       of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
       PARTICULAR PURPOSE. You are solely responsible for determining the
       appropriateness of using or redistributing the Work and assume any
       risks associated with Your exercise of permissions under this License.

    8. Limitation of Liability. In no event and under no legal theory,
       whether in tort (including negligence), contract, or otherwise,
       unless required by applicable law (such as deliberate and grossly
       negligent acts) or agreed to in writing, shall any Contributor be
       liable to You for damages, including any direct, indirect, special,
       incidental, or consequential damages of any character arising as a
       result of this License or out of the use or inability to use the
       Work (including but not limited to damages for loss of goodwill,
       work stoppage, computer failure or malfunction, or any and all
       other commercial damages or losses), even if such Contributor
       has been advised of the possibility of such damages.

    9. Accepting Warranty or Additional Liability. While redistributing
       the Work or Derivative Works thereof, You may choose to offer,
       and charge a fee for, acceptance of support, warranty, indemnity,
       or other liability obligations and/or rights consistent with this
       License. However, in accepting such obligations, You may act only
       on Your own behalf and on Your sole responsibility, not on behalf
       of any other Contributor, and only if You agree to indemnify,
       defend, and hold each Contributor harmless for any liability
       incurred by, or claims asserted against, such Contributor by reason
       of your accepting any such warranty or additional liability.

    END OF TERMS AND CONDITIONS

    APPENDIX: How to apply the Apache License to your work.

       To apply the Apache License to your work, attach the following
       boilerplate notice, with the fields enclosed by brackets "[]"
       replaced with your own identifying information. (Don't include
       the brackets!)  The text should be enclosed in the appropriate
       comment syntax for the file format. We also recommend that a
       file or class name and description of purpose be included on the
       same "printed page" as the copyright notice for easier
       identification within third-party archives.

    Copyright [yyyy] [name of copyright owner]

    Licensed under the Apache License, Version 2.0 (the "License");
    you may not use this file except in compliance with the License.
    You may obtain a copy of the License at

        http://www.apache.org/licenses/LICENSE-2.0

    Unless required by applicable law or agreed to in writing, software
    distributed under the License is distributed on an "AS IS" BASIS,
    WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
    See the License for the specific language governing permissions and
    limitations under the License.

## Go standard library

The TautWeekly Manager and Windows installer/uninstaller executables are built
with Go and contain portions of the Go standard library under the following
license:

> Copyright 2009 The Go Authors.
>
> Redistribution and use in source and binary forms, with or without
> modification, are permitted provided that the following conditions are met:
>
> * Redistributions of source code must retain the above copyright notice,
>   this list of conditions and the following disclaimer.
> * Redistributions in binary form must reproduce the above copyright notice,
>   this list of conditions and the following disclaimer in the documentation
>   and/or other materials provided with the distribution.
> * Neither the name of Google LLC nor the names of its contributors may be
>   used to endorse or promote products derived from this software without
>   specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
> AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
> IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
> ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
> LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
> CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
> SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
> INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
> CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
> ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
> POSSIBILITY OF SUCH DAMAGE.

## Tailscale CLI and daemon

The maintained container images copy the `tailscale` and `tailscaled` binaries
from the official pinned `tailscale/tailscale:v1.102.2` multi-architecture
image. TautWeekly does not modify those binaries. Tailscale and its contributors
publish the source at [tailscale/tailscale](https://github.com/tailscale/tailscale/tree/v1.102.2)
and the corresponding dependency inventory under
[licenses](https://github.com/tailscale/tailscale/tree/v1.102.2/licenses).

Tailscale is distributed under the BSD 3-Clause License:

> Copyright (c) 2020 Tailscale Inc & contributors.
>
> Redistribution and use in source and binary forms, with or without
> modification, are permitted provided that the following conditions are met:
>
> 1. Redistributions of source code must retain the above copyright notice,
>    this list of conditions and the following disclaimer.
> 2. Redistributions in binary form must reproduce the above copyright notice,
>    this list of conditions and the following disclaimer in the documentation
>    and/or other materials provided with the distribution.
> 3. Neither the name of the copyright holder nor the names of its contributors
>    may be used to endorse or promote products derived from this software
>    without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
> AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
> IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
> ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
> LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
> CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
> SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
> INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
> CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
> ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
> POSSIBILITY OF SUCH DAMAGE.

## Container runtime components

The published NAS and FreeBSD-compatible OCI container is built on Debian and installs PowerShell,
ImageMagick, Python, tini, gosu, curl, and their operating-system dependencies.
Those components are not TautWeekly for Plex artwork or original source and
remain subject to their respective upstream licenses. The build downloads the
official PowerShell archives for amd64 and arm64 and verifies their published
SHA-256 digests before installation.

## Product names and services

Plex, Plex Media Server, Tautulli, Docker, Podman, FreeBSD, Linux, QNAP, Unraid,
Apple, macOS, Windows, Debian, Ubuntu, Red Hat, IMDb, and Rotten Tomatoes are
names or marks of their respective owners.
References describe compatibility and data sources only and do not imply
endorsement, sponsorship, or affiliation.
