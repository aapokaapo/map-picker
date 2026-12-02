// Map/mode pool. Order here is the order shown on the site.
// A map can be a plain name, or an object:
//   { map, variants }   one entry per variant (e.g. "Origin 3 Flag", "Origin 5 Flag");
//                       banning or picking one variant also blocks the others
//   { map, off: true }  offered on Create Room but unticked by default
// The room creator can still untick any combination when creating a room.
module.exports = {
  'King of the Hill': [
    'Streets', 'Solitude', 'Live Fire', 'Recharge', 'Lattice',
    { map: 'Interference', off: true },
    { map: 'Vacancy', off: true },
  ],
  'Strongholds': [
    'Recharge', 'Live Fire',
    { map: 'Streets', off: true },
    { map: 'Interference', off: true },
  ],
  'Capture the Flag': [
    'Aquarius',
    { map: 'Origin', variants: ['3 Flag', '5 Flag'] },
    'Empyrean',
    { map: 'Fortress', off: true },
    { map: 'Forbidden', off: true },
  ],
  'Oddball': [
    'Streets', 'Live Fire', 'Recharge', 'Lattice',
    { map: 'Vacancy', off: true },
  ],
  'Slayer': [
    'Live Fire', 'Recharge', 'Streets', 'Solitude', 'Origin',
    { map: 'Interference', off: true },
  ],
};
