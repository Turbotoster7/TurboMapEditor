# Contributing to TurboMapEditor

Everyone is welcome: code, maps, bug reports and docs. The README says how to set the editor up.

## How to send a change

1. **Fork** the repository. With write access, make a branch of your own instead, such as
   `feature/bridge-tool`, `fix/road-snap` or `map/desert-town`.
2. Make the change and test it.
3. Open a **Pull Request to `main`**. Say what changed and how you tested it; a screenshot helps.
4. A maintainer reviews it and merges it when it is ready.

## Rules

- **Never push directly to `main`.** Whoever does loses access to the repository.
- One Pull Request, one thing. Small ones are merged faster.
- For something big, open an Issue first, so that two people do not do the same work.
- No game files, and nothing taken from another author's mod without their permission.
- No cheats, malware or hidden downloads. The editor runs on the player's own PC only: nothing may
  send data anywhere without saying so.
- Be respectful. A review is about the code, not the person.

## Code

- Code, comments, docs and the editor's texts are in English.
- Check what you changed: `python -m py_compile <file>.py`, `node --check <file>.js`. After a change to
  `tool/RoadTool.cs`, build it with `powershell -File tool\build.ps1` and build a mod with it.
- Found out something about the game's files? Add it to `docs/techniques.md` or
  `docs/file-formats.md`, with the date and how you know it.

## Maps

- Send the project file (`projects/<name>.json`), not only a finished `.fbmod`: the project can be
  reviewed, fixed and built again.
- Put your nick in the project's description. It goes into the mod, so players see who built the map.
- **Test the map in the game before you send it**, alone in a session with no other map mod, and drive
  through all of it. Say what you tested.
- Keep it small. A map that brings too much into one area crashes the game: stay under about 15 MB of
  new data per area (`docs/world_plan.md`, "Sublevel budget").
- No dead ends without a way out, and think of pursuits: the cops' AI does not know new roads.
- Everyone in a session needs the same map. Which maps the TurboRivals servers use is the
  maintainers' decision.

## Credit

Add yourself to [CONTRIBUTORS.md](CONTRIBUTORS.md) in your Pull Request. Please do not sign parts of the
code: several people end up editing the same lines, and Git already shows who wrote what.

Your commits show the name and e-mail set in your Git. To keep your e-mail private, use the
`noreply` address from GitHub's *Settings > Emails*.

## License

TurboMapEditor is under the GNU General Public License, version 3 only ([LICENSE](LICENSE)). By sending
a Pull Request you agree that your work is published under it, and you confirm that it is yours to give.

Parts by others keep their own licenses, named next to them. What `data/` describes comes from Need for
Speed Rivals, which belongs to Electronic Arts; the license does not cover it. This project is not
affiliated with EA.
