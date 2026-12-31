--!nonstrict
-- The panel for requests. It takes the keyboard. When Opensky has the request, the panel
-- closes, and the window below gets the keyboard back.
local common = require("./common.luau")

local open = false
local sent = false -- the panel must close as soon as Opensky has the request
local stoppable = false -- the panel opened during a request
local draft = ""
local field = 0 -- a new number makes a new text field with the focus

local function submit(text)
  if not sent and not common.busy() and noctalia.string.trim(text) ~= "" then
    sent = true
    common.send({ action = "ask", text = text })
  end
end

local function button()
  -- Opensky often stops before the click, because the mouse moves. So the button stays there
  -- after the end of the request. If not, the click would open the settings.
  if stoppable or common.busy() then
    return {
      glyph = "player-stop",
      enabled = common.busy(),
      tooltip = noctalia.tr("stop"),
      onClick = function()
        common.send({ action = "stop" })
      end,
    }
  end
  return {
    glyph = "settings",
    tooltip = noctalia.tr("open_settings"),
    onClick = function()
      noctalia.openSettings()
      panel.close() -- the settings need the keyboard
    end,
  }
end

local function render()
  local mode, reply = noctalia.state.get("mode"), noctalia.state.get("reply")
  local children = { common.header("send", "primary", "Opensky", button()) }
  local nodes = {}
  local function tip(text)
    table.insert(nodes, ui.label({ text = text, color = "on_surface_variant" }))
  end
  if mode == "working" then
    tip(noctalia.tr("continues"))
    tip(noctalia.state.get("status"))
  elseif mode == "question" then
    tip(noctalia.tr("asks"))
  elseif mode ~= "starting" then
    if noctalia.getConfig("provider") == "none" then
      tip(noctalia.tr("no_ai"))
    end
    if reply then
      table.insert(nodes, common.reply(reply))
    end
  end
  -- While Opensky works, there is no text field, because it does one request at a time.
  if mode ~= "working" and mode ~= "question" then
    local input = {
      key = "field" .. field,
      value = draft,
      placeholder = noctalia.tr("ask"),
      focus = true,
      onChange = function(text)
        draft = text
      end,
      onSubmit = submit,
    }
    table.insert(children, ui.input(input))
  end
  table.insert(children, ui.scroll({ key = "text", flexGrow = 1, gap = 8 }, nodes))
  panel.render(ui.column({ gap = 10, flexGrow = 1 }, children))
end

function onOpen()
  open, sent, stoppable = true, false, common.busy()
  field += 1
  noctalia.state.set("open", "panel")
  if noctalia.state.get("mode") == "answer" then
    noctalia.state.set("mode", "idle") -- the answer is in this panel too
  end
  render()
end

function onClose()
  open = false
  if noctalia.state.get("open") == "panel" then
    noctalia.state.set("open", nil)
  end
end

noctalia.state.watch("status", function()
  if open then
    render()
  end
end)

noctalia.state.watch("mode", function(mode)
  if not open then
    return
  elseif sent and mode == "working" then
    open, draft = false, ""
    noctalia.state.set("open", nil)
    return panel.close()
  elseif not common.busy() then
    sent = false
    field += 1
  end
  render()
end)
