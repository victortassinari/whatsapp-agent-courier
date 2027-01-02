# Third-party licenses

This repository ships no third-party code: `npm ci` downloads the npm packages, each with its own license file in `node_modules`. The Python client uses
only the standard library.

There are two direct dependencies. The first is [baileys](https://github.com/WhiskeySockets/Baileys) 7.3.1, MIT license, Copyright (c) 2026 Rajeh Taher/WhiskeySockets. With
what it brings, they are 51 packages, per what is declared in `package-lock.json`:

| License | Packages |
| --- | --- |
| MIT | 35, among them `baileys` and `libsignal` (both by Rajeh Taher/WhiskeySockets) |
| BSD-3-Clause | 12: `@hapi/boom`, `@hapi/hoek`, `protobufjs` and nine `@protobufjs/*` |
| Apache-2.0 | `long` |
| BlueOak-1.0.0 | `lru-cache` |
| ISC | `split2` |
| 0BSD | `tslib` |

One of them, `baileys-core`, brings a WebAssembly compiled from 94 Rust crates, which `package-lock.json` does not show. The list and the text of each
license come in the package itself, in `node_modules/baileys-core/THIRD_PARTY_LICENSES.md`:

| License | Crates |
| --- | --- |
| MIT or Apache-2.0, at choice | 72 |
| MIT | 11 |
| BSD-3-Clause, Zlib, Unicode-3.0 | 2 of each, among them `curve25519-dalek` (BSD-3-Clause) and `foldhash` (Zlib) |
| Apache-2.0 | 1 |
| Unlicense or MIT, at choice | 1, `memchr` |
| two together: MIT and Apache-2.0; MIT and BSD-3-Clause; (MIT or Apache-2.0) and Unicode-3.0 | 1 of each |

The second is [sharp](https://github.com/lovell/sharp) 0.35.6, Apache-2.0, which opens the image chosen for the photo of a group. It brings `detect-libc` (Apache-2.0),
`semver` (ISC), `@img/colour` (MIT) and the compiled part for your system, `@img/sharp-*`, which includes [libvips](https://github.com/libvips/libvips), LGPL-3.0-or-later,
as a library apart.

None is GPL. Whoever redistributes the `node_modules` folder together has to carry the notices of each package. The table changes when baileys is updated.
