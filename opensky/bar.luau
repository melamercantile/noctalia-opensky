--!nonstrict
-- The icon in the bar. It is in the pictures that Opensky compares, so it has the same look
-- all the time while Opensky works.
local common = require("./common.luau")

local looks = {
  idle = { "send", "on_surface" },
  starting = { "loader-2", "primary" },
  listening = { "microphone", "primary" },
  working = { "loader-2", "primary" },
  recording = { "video", "error" },
  question = { "hand-stop", "error" },
  answer = { "message", "primary" },
}

local function draw()
  local look = looks[noctalia.state.get("mode") or "idle"]
  barWidget.setGlyph(look[1])
  barWidget.setGlyphColor(look[2])
  barWidget.setTooltip(if common.busy() then nil else "Opensky")
end

function onClick()
  local panel = if noctalia.state.get("question") then ":message" else ":panel"
  noctalia.togglePanel(common.id .. panel)
end

function onRightClick()
  common.send({ action = "stop" })
end

noctalia.state.watch("mode", draw)
draw()
