# Repo City browser extension

Adds a **View as city** button to every GitHub repository page. The button opens the repository in [Repo City](https://sooforce.github.io/repo-city/) as an interactive 3D city.

## Install (Chrome, Edge, Brave, Arc)

1. Download this repository ([ZIP](https://github.com/sooforce/repo-city/archive/refs/heads/main.zip)) and unzip it.
2. Open `chrome://extensions` (in Edge: `edge://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the `extension` folder.
5. Open any repository on GitHub. The button appears next to Watch / Fork / Star, or in the bottom-right corner if GitHub's layout changes.

## Install (Firefox)

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and choose `extension/manifest.json`.

Firefox removes temporary add-ons when it restarts.

## Privacy

The extension only reads the address of the GitHub page you are on, to build the link. It sends no data anywhere and asks for no extra permissions.
