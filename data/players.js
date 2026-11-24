// The player list now comes from your Google Sheet (see config.js → PLAYERS).
// This file only defines the 4 auction sets and how sheet roles map to them.
const SET_NAMES = ["Batters", "Wicket-Keepers", "All-Rounders", "Bowlers"]
const ROLE_OF_SET = { "Batters": "Batter", "Wicket-Keepers": "Wicket-Keeper", "All-Rounders": "All-Rounder", "Bowlers": "Bowler" }

function setForRole(raw) {
  const r = String(raw || "").toLowerCase().replace(/[^a-z]/g, "")
  if (!r || r === "unknown") return null
  if (r.indexOf("keeper") !== -1 || r === "wk") return "Wicket-Keepers"
  if (r.indexOf("allrounder") !== -1) return "All-Rounders"
  if (r.indexOf("bowler") !== -1) return "Bowlers"
  if (r.indexOf("batter") !== -1 || r.indexOf("batsman") !== -1 || r.indexOf("opener") !== -1 || r.indexOf("opening") !== -1) return "Batters"
  return null
}

module.exports = { SET_NAMES: SET_NAMES, ROLE_OF_SET: ROLE_OF_SET, setForRole: setForRole }