# Third-party notices

These notices cover the identified third-party stylesheet, embedded font and Tesseract photo-text reader (code and English data) only. They are **not** a license for the project's own HTML, JavaScript, documentation, or image assets.

## Tailwind CSS

`assets/tailwind-frozen.css` is a frozen Tailwind CSS 3.4.17 build; the generated stylesheet includes Tailwind's upstream version/license header. Tailwind Labs, Inc. — MIT License. The full notice is in [`third_party_licenses/Tailwind-MIT.txt`](third_party_licenses/Tailwind-MIT.txt).

## Vazirmatn

`assets/vazirmatn-inlined.css` embeds six WOFF2 faces. Their font metadata identifies the family as Vazirmatn and reports version 33.003; this matches the upstream [v33.003 release](https://github.com/rastikerdar/vazirmatn/releases/tag/v33.003). The upstream project publishes Vazirmatn under SIL Open Font License 1.1 and credits the Vazirmatn Project Authors. The full notice is in [`third_party_licenses/Vazirmatn-OFL-1.1.txt`](third_party_licenses/Vazirmatn-OFL-1.1.txt). The embedded files have not been byte-compared with an upstream release archive.

## Tesseract

`assets/vendor/tesseract-7.0.0/` holds tesseract.js 7.0.0 (`tesseract.min.js`, `worker.min.js`) and tesseract.js-core 7.0.0 (the three `tesseract-core-*lstm.wasm.js` files), both Apache-2.0, copied unchanged from the npm packages. The licence texts are in [`third_party_licenses/tesseract.js-Apache-2.0.txt`](third_party_licenses/tesseract.js-Apache-2.0.txt), [`third_party_licenses/tesseract.js-core-Apache-2.0.txt`](third_party_licenses/tesseract.js-core-Apache-2.0.txt) and [`third_party_licenses/tesseract.js-bundled-notices.txt`](third_party_licenses/tesseract.js-bundled-notices.txt). `eng.traineddata.gz` is the English data from @tesseract.js-data/eng 1.0.0; the package licence is MIT and the trained data comes from the Tesseract project (Apache-2.0).

## Site images

The PNG source images and generated WebP images under `assets/img/` have no author, source URL, or license metadata recorded in this workspace. The owner has confirmed that the bundled images may be redistributed. These image files are not relicensed by this file; preserve any attribution requirements that apply.

## Project license

No project-level `LICENSE` is included. The owner must choose whether to grant a license for the project's own work; no license has been invented here.
