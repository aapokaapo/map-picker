// Map/mode pool. Order here is the order shown on the site.
// A map can be a plain name, or an object:
//   { map, variants }   the picker must choose a variant (e.g. Origin CTF: 5 Flag or 3 Flag)
//   { map, off: true }  offered on Create Room but unticked by default
// The room creator can still untick any combination when creating a room.
module.exports = {
  'King of the Hill': ['Streets', 'Solitude', 'Live Fire', 'Recharge', 'Lattice'],
  'Strongholds': ['Recharge', 'Live Fire'],
  'Capture the Flag': [
    'Aquarius',
    { map: 'Origin', variants: ['5 Flag', '3 Flag'] },
    'Empyrean',
    { map: 'Fortress', off: true },
    { map: 'Forbidden', off: true },
  ],
  'Oddball': ['Streets', 'Live Fire', 'Recharge', 'Lattice'],
  'Slayer': ['Live Fire', 'Recharge', 'Streets', 'Solitude', 'Origin'],
};
