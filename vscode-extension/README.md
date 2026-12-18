# Repo City for VS Code

See the folder you have open as a 3D city, right beside your code. Folders are districts, files are buildings: taller means bigger, colour means language.

- **Updates as you code.** Save, create or delete files and the city changes within a second, keeping your camera where it was.
- **Follows you around.** Switch editor tabs and the matching building lights up. Click a building and the file opens.
- **Everything from the website:** start-here tour, risky files, import arcs, unused files, import cycles, code search (Shift+Enter in the search box), changes since you last opened the city, reports.
- **Private by design.** Files are read by the editor and never uploaded. The only network request is the optional dependency check against the public OSV database, which runs only when you click it.

## Use it

- Run **Repo City: Open Workspace as a City** from the Command Palette, click **City** in the status bar, or use the globe button in the editor title bar.
- Right-click a file in the Explorer and choose **Show This File in Repo City**.

## Settings

- `repoCity.maxFiles` (default 50,000): the most files to draw.
- `repoCity.exclude`: glob of folders to leave out (dependencies and build output by default).

## Install from the .vsix

Extensions view → `…` menu → **Install from VSIX…**, then pick `repo-city-1.0.0.vsix`. Or: `code --install-extension repo-city-1.0.0.vsix`.

## Build

```sh
./build.sh   # copies the site into media/ and runs vsce package
```

MIT licence. Website: https://sooforce.github.io/repo-city/
