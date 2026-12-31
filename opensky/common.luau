--!nonstrict
-- What the icon, the panels and the service share.
--
-- The service writes this state: mode ("idle", "starting", "working", "question" or "answer"),
-- status, question and reply. The panels write "open", the name of the panel that is open,
-- and "send", a message for bridge.js.
local common = { id = "melamercantile/opensky" }

function common.busy()
  local mode = noctalia.state.get("mode")
  return mode == "starting" or mode == "working" or mode == "question"
end

function common.send(message)
  noctalia.state.set("send", message)
end

-- The first row of a panel, with one small button at its end.
function common.header(glyph, color, title, button)
  button.variant, button.controlSize = "ghost", "sm"
  return ui.row({ key = "header", gap = 8, align = "center" }, {
    ui.glyph({ name = glyph, size = 16, color = color }),
    ui.label({ text = title, fontWeight = "bold", flexGrow = 1 }),
    ui.button(button),
  })
end

-- An answer is plain text, as in Opensky itself.
function common.reply(reply)
  return ui.label({ text = reply.text, color = if reply.problem then "error" else "on_surface" })
end

return common
