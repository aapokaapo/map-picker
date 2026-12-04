# Halo Infinite Map Veto

Map veto website for competitive Halo Infinite series. It needs Node.js 18 or newer and has no npm dependencies.

live website is at https://mappicker.aapokaapostats.site

```bash
npm start          # http://localhost:3000  (change the port with PORT=8080 npm start)
npm test           # run a full veto through the API
```

## How it works
1. **Create Room**: the captain enters a team name and picks Home or Away. Then they choose:
   - series length (BO3/5/7/9, default BO7)
   - bans per team (default 1)
   - who bans first
   - who picks first (the higher seed, who picks games 1, 3, 5 and 7 in a BO7)
   - which map/mode combinations are in the pool
2. The page shows a 5-character **room code** and an invite link (`/CODE`).
3. **Join Room**: the other captain joins with the code. Anyone who joins after both seats are taken becomes a spectator.
4. Once both captains press **Ready**, the **ban phase** starts. Captains take turns banning one **map/mode combination** each (e.g. Streets Slayer). The same map stays available in its other modes.
5. In the **pick phase**, captains take turns picking map/mode combinations until the series has enough games. A combination can only be played once.
   - **Random Pick** picks one at random from the combinations still available.
   - Origin CTF is offered as two options, **Origin 3 Flag** and **Origin 5 Flag**, on Create Room and the pick board. Banning or picking either one removes the other too.
   - Random Pick only chooses from what's still available, so it never repeats a map/mode already picked in the series (including the other Origin CTF option).
   - Every map/mode counts as one option for Random Pick. Origin CTF is one option, not two; once it's chosen, 3 Flag or 5 Flag is picked at random.
6. **Copy series** (under Series) copies the result as text ready to paste into Discord: the teams, the bans, and each game's mode, map and who picked it.

Options in Create Room:

- **Games 2, 5 and 7 are Slayer** (on by default). Those games can only be Slayer, and the other games (1, 3, 4, 6) can only be objective modes. In BO3 it's just game 2; in BO5, games 2 and 5. Random Pick follows the rule too. Create Room refuses a pool that doesn't have enough Slayer and objective combinations.
- **The same map can only be played once in the series** (off by default).

The server refuses a ban or pick that would leave too few combinations to finish the series (those tiles are greyed out, and hovering one says why).

## Map pool
The pool is set in `maps.js`. Current season:

| Mode | Ticked by default | Available, unticked by default |
|---|---|---|
| King of the Hill | Streets, Solitude, Live Fire, Recharge, Lattice | Interference, Vacancy |
| Strongholds | Recharge, Live Fire | Streets, Interference |
| Capture the Flag | Aquarius, Origin 3 Flag, Origin 5 Flag, Empyrean | Fortress, Forbidden |
| Oddball | Streets, Live Fire, Recharge, Lattice | Vacancy |
| Slayer | Live Fire, Recharge, Streets, Solitude, Origin | Interference |

## Lost connection / rejoining
- The room code is all a captain needs. The browser remembers each captain's seat. After a lost connection (bad network, phone sleeping, server restart) the page reconnects by itself. Opening the room link, or using **Join Room** with the room code, also puts the captain back in their seat.
- Seats are tied to the browser. Once a room has two captains, anyone else who joins with the code becomes a **spectator**, including a captain on a different device or with cleared browser data. Nobody can take over a captain's seat.
- The other captain sees **Disconnected**. If it's the disconnected captain's turn, the page says it's waiting for them. Nothing is decided for them, and the veto continues when they're back.

Rooms are kept for **24 hours after the last activity** (`ROOM_TTL_HOURS`). They're saved to `data/rooms.json` (`DATA_FILE`), so a server restart doesn't lose them.

## Running with pm2
```bash
npm install -g pm2
pm2 start ecosystem.config.js     # starts on port 3000 (edit ecosystem.config.js to change)
pm2 save                          # remember the app
pm2 startup                       # start pm2 on boot (run the command it prints)
```
Useful: `pm2 logs map-picker`, `pm2 restart map-picker`, `pm2 status`.
Keep it to **one instance** (don't use `-i max` or cluster mode). Rooms live in the process's memory, so several processes would each have different rooms.
Rooms are saved to `data/rooms.json` on every change and when pm2 stops or restarts the app, so a restart doesn't lose any vetoes.

## Images
- Map banners: `public/img/maps/<name>.png`. The file name is the map name in lowercase with spaces replaced by `-` (e.g. `live-fire.png`, 535×157).
- Mode icons: `public/img/modes/<mode>.png` (e.g. `capture-the-flag.png`, white on a transparent background).

Maps without an image are shown as a generated banner with the map name. Add the file and restart the server.

### Making a new map banner
`tools/make-banner.py` turns any screenshot into a banner that matches the others: 535×157, slanted edges, dark bar and the name in **Horyzen**, the font used on the original banners. Horyzen is by LyonsType, licensed CC BY-NC-SA 4.0: non-commercial use, credit required (see `tools/fonts/HORYZEN-LICENSE.md`). It's bundled in `tools/fonts/`. If it's missing, the script falls back to Exo 2 Light (SIL OFL).

```bash
pip install pillow
python3 tools/make-banner.py lattice-screenshot.jpg "Lattice"            # writes public/img/maps/lattice.png
python3 tools/make-banner.py shot.png "Fortress" --focus 0.3              # crop a bit higher up
```
