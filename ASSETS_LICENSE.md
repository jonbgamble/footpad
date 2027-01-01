# Asset Licensing & Third-Party Carve-Out

The root [LICENSE](LICENSE) (GNU Affero General Public License v3.0) applies to Footpad's **source code, build scripts, asset pipeline tooling, HTML/CSS, and documentation**

Game art and media assets (under `assets/` and runtime media directories such as `www/mesh/`, `www/anim/`, `www/tex/`, `www/bundles/`, and any future `www/audio/`) are **excluded from the AGPLv3 license** and governed as follows:

## 1. Original Footpad Assets

Unless noted otherwise, original 3D models, outfits, textures, maps, UI artwork, and audio authored specifically for Footpad are licensed under the **Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)** license, excluding any embedded or derived third-party data described below.

## 2. Third-Party Assets & Tool Outputs

Third-party assets and assets generated through third-party services retain their respective upstream terms and are **not** relicensed under AGPLv3 or CC BY-SA 4.0:

- **Mixamo (Adobe):** Character rigs, auto-rigged meshes, and animation clips exported from Mixamo (including `.fbx` files in `assets/mesh/` and `assets/anim/`, and runtime `.glb` files derived from them in `www/mesh/` and `www/anim/`) remain subject to Adobe / Mixamo's Terms of Use. They are included for use in Footpad and may not be extracted or redistributed as standalone open-source assets outside those terms.
- **MPFB2 / MakeHuman:** Base human geometry generated with MPFB2 (`assets/scratch/`) originates from MakeHuman Community assets (CC0 1.0 upstream); once rigged via Mixamo, the resulting rigged files incorporate Mixamo skeleton/skinning data subject to Mixamo's terms.
- **Hairstyles:** Geometry and textures adapted from the MakeHuman Community [Hair 01](https://static.makehumancommunity.org/assets/assetpacks/hair01.html) and [system assets](https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) collections (CC0 1.0), and [Hair 02](https://static.makehumancommunity.org/assets/assetpacks/hair02.html) (CC BY). See the linked packs for individual artists and attribution details. The exported overlays include the same Mixamo rig as the bodies.
- **Music & Other External Media:** Any future third-party music, sound effects, fonts, or reference assets remain under the license granted by their respective authors/rightsholders.

## Self-Hosting & Forks

If you fork or self-host Footpad under AGPLv3, you are responsible for complying with the terms of any third-party assets you choose to retain, or replacing them with your own assets.
