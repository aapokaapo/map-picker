# Halo Infinite Map Veto

Map veto website for competitive Halo Infinite series. It needs Node.js 18 or newer and has no npm dependencies.

```bash
npm start          # http://localhost:3000  (change the port with PORT=8080 npm start)
npm test           # run a full veto through the API
```

## How it works
1. **Create Room**: the captain enters a team name, picks Home or Away, and chooses the series length (BO3/5/7/9), the number of bans per team, who starts bans (Home/Away), who starts picks (Home/Away) and the map pool for each mode.
2. The page shows a 5-character **room code** and an invite link (`/CODE`).
3. **Join Room**: the other captain joins with the code. Anyone who joins after both seats are taken becomes a spectator.
4. Once both captains press **Ready**, the **ban phase** starts: captains take turns banning map+mode combinations.
5. In the **pick phase**, captains take turns picking map+mode combinations until the series has enough games. **Random Pick** picks one at random from the combinations still available.

Optional: "The same map can only be played once in the series" (on by default). The server refuses a ban that would leave too few maps to finish the series.

The map list is in `maps.js`. Update it to match the current competitive rotation.

Rooms are kept in server memory and removed after 6 hours of inactivity. Restarting the server deletes all rooms.
