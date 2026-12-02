# Halo Infinite Map Veto

Map veto website for competitive Halo Infinite series. It needs Node.js 18 or newer and has no npm dependencies.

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
   - Origin CTF asks the picker to choose **5 Flag or 3 Flag**. A Random Pick also picks the variant at random.

Optional: "The same map can only be played once in the series" (off by default). The server refuses a ban that would leave too few combinations to finish the series.

## Map pool
The pool is set in `maps.js`. Current season:

| Mode | Maps |
|---|---|
| King of the Hill | Streets, Solitude, Live Fire, Recharge, Lattice |
| Strongholds | Recharge, Live Fire |
| Capture the Flag | Aquarius, Origin (5 or 3 Flag), Empyrean, plus Fortress and Forbidden (unticked by default) |
| Oddball | Streets, Live Fire, Recharge, Lattice |
| Slayer | Live Fire, Recharge, Streets, Solitude, Origin |

Rooms are kept in server memory and removed after 6 hours of inactivity. Restarting the server deletes all rooms.

## Images
- Map banners: `public/img/maps/<name>.png`. The file name is the map name in lowercase with spaces replaced by `-` (e.g. `live-fire.png`, 535×157).
- Mode icons: `public/img/modes/<mode>.png` (e.g. `capture-the-flag.png`, white on a transparent background).

Maps without an image are shown as a generated banner with the map name. Add the file and restart the server.

### Making a new map banner
`tools/make-banner.py` turns any screenshot into a banner that matches the others: 535×157, slanted edges, dark bar and the name in **Horyzen**, the font used on the original banners. Horyzen is by LyonsType and licensed CC BY-NC-SA 4.0 (non-commercial, credit required). It isn't bundled: download it from DaFont and put `Horyzen*.ttf` in `tools/fonts/`. The script then uses it automatically. Until then it falls back to Exo 2 Light (SIL OFL, bundled).

```bash
pip install pillow
python3 tools/make-banner.py lattice-screenshot.jpg "Lattice"            # writes public/img/maps/lattice.png
python3 tools/make-banner.py shot.png "Fortress" --focus 0.3              # crop a bit higher up
```
