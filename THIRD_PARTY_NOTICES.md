# Third-Party Notices & Upstream Attribution

This repository (**Folia for PICO Space Pro**) is an **unofficial community port** licensed under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)**.

---

## 1. Upstream Project

- **[Folia (`chthollyphile/folia-major`)](https://github.com/chthollyphile/folia-major)**
  - **License**: GNU Affero General Public License v3.0 (AGPL-3.0)
  - **Copyright**: Respective upstream authors and contributors.
  - **Modifications & Compliance Notice (AGPL-3.0 Section 5 & Section 13)**:
    - This fork derives from Folia (`v0.8.2` baseline) and adds PICO OS 6 / WebXR 3D spatial stages, OPFS local file import fallback, the standalone **Tessera (织象)** kinetic typography visualizer (2D & VR 3D), expanded **Cappella (群唱)** avatars/stickers, and the standalone on-device Android host service (`apps/route-b-pico-spatial/`).
    - Whenever a modified version or compiled binary/APK (such as a GitHub Release asset) is distributed or run as a network service, the complete corresponding source code is provided under AGPL-3.0 in this repository at the matching release tag.
    - This repository is **not affiliated with or endorsed by** the upstream Folia authors. Please report PICO/WebXR/APK-specific issues in this repository rather than upstream.

---

## 2. Bundled Data & Runtime Components

| Component | Purpose | License |
| --- | --- | --- |
| **`nebbia-strokes`** (`apps/route-a-webspatial/public/licenses/nebbia-strokes/`) | CJK stroke outline data used by the Nebbia visualizer | Arphic Public License (`ARPHICPL.TXT` / `COPYING.txt` / `NOTICE.txt`) |
| **[`nodejs-mobile`](https://github.com/nodejs-mobile/nodejs-mobile)** (`18.20.4`, downloaded at build time into `app/libnode/`) | Embedded Node.js runtime (`libnode.so`) for the standalone PICO APK | MIT License / Node.js Licenses |
| **[`@neteasecloudmusicapienhanced/api`](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced)** | Local backend API service bundled into the standalone PICO runtime | MIT License |

> **Note on APK & Binary Builds**: Generated `libnode.so`, `nodejs-project.zip`, `web-dist.zip`, and `*.apk` files are excluded from Git via `.gitignore`. All scripts needed to reproduce the APK build are provided under `scripts/`.

---

## 3. Core Open-Source Libraries

The frontend and WebXR layers rely on open-source packages managed via `apps/route-a-webspatial/package.json` and `package-lock.json`, including:

- **React** & **React Three Fiber / Drei** (`@react-three/fiber`, `@react-three/drei`) — MIT License
- **Three.js** (`three`) — MIT License
- **PixiJS** (`pixi.js`) — MIT License
- **Framer Motion** (`framer-motion`) — MIT License
- **Pretext** (`@chenglou/pretext`) — MIT License
- **Zustand** (`zustand`) — MIT License
- **Lucide Icons** (`lucide-react`) — ISC License
- **Tailwind CSS** (`tailwindcss`) — MIT License
- **Vite** (`vite`) — MIT License

Each dependency remains governed by its respective upstream license inside `node_modules/`.

---

## 4. AI-Generated Visual Assets (`cappella/avatar` & `cappella/emo`)

- Upstream built-in avatars (`avatar1`–`avatar17`) and original stickers were generated with **GPT Image2**.
- Additional avatars (`avatar18`–`avatar29`) and stickers (`chill1`, `happy2`, `happy3`, `love2`, `moved1`, `normal2`, `shock1`, `shy1`, `sleepy4`, `vibe4`, `vibe5`) added in this port were generated with **Gemini / Nano Banana**.
- Per the upstream README notices in both directories, these AI-generated images are not restricted by the repository's AGPL-3.0 code license and may be freely used, modified, and redistributed. See:
  - [`apps/route-a-webspatial/src/components/visualizer/cappella/avatar/README.md`](./apps/route-a-webspatial/src/components/visualizer/cappella/avatar/README.md)
  - [`apps/route-a-webspatial/src/components/visualizer/cappella/emo/README.md`](./apps/route-a-webspatial/src/components/visualizer/cappella/emo/README.md)
