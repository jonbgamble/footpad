# Asset Licensing & Third-Party Carve-Out

The root [LICENSE](LICENSE) (GNU Affero General Public License v3.0) applies to Footpad's **source code, build scripts, asset pipeline tooling, HTML/CSS, and documentation**

Game art and media assets (under `assets/` and runtime media directories such as `www/meshes/`, `www/animations/`, `www/textures/`, and any future `www/audio/`) are **excluded from the AGPLv3 license** and governed as follows:

## 1. Original Footpad Assets

Unless noted otherwise, original 3D models, outfits, textures, maps, UI artwork, and audio authored specifically for Footpad are licensed under the **Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)** license, excluding any embedded or derived third-party data described below.

## 2. Third-Party Assets & Tool Outputs

Third-party assets and assets generated through third-party services retain their respective upstream terms and are **not** relicensed under AGPLv3 or CC BY-SA 4.0:

- **Mixamo (Adobe):** Character rigs, auto-rigged meshes, and animation clips exported from Mixamo (including `.fbx` files in `assets/meshes/` and `assets/animations/`, and runtime `.glb` files derived from them in `www/meshes/` and `www/animations/`) remain subject to Adobe / Mixamo's Terms of Use. They are included for use in Footpad and may not be extracted or redistributed as standalone open-source assets outside those terms.
- **MPFB2 / MakeHuman:** Base human geometry generated with MPFB2 (`assets/inbox/`) originates from MakeHuman Community assets (CC0 1.0 upstream); once rigged via Mixamo, the resulting rigged files incorporate Mixamo skeleton/skinning data subject to Mixamo's terms.
- **Music & Other External Media:** Any future third-party music, sound effects, fonts, or reference assets remain under the license granted by their respective authors/rightsholders.

## Self-Hosting & Forks

If you fork or self-host Footpad under AGPLv3, you are responsible for complying with the terms of any third-party assets you choose to retain, or replacing them with your own assets.
