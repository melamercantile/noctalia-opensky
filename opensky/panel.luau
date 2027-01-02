--!nonstrict
-- The panel for requests. It takes the keyboard. When Opensky has the request, the panel
-- closes, and the window below gets the keyboard back.
local common = require("./common.luau")

local open = false
local sent = false -- the panel must close as soon as Opensky has the request
local stoppable = false -- the panel opened during a request
local draft = ""
local warned = false -- the panel shows why the window of Opensky cannot do much here
local field = 0 -- a new number makes a new text field with the focus

local function submit(text)
  if not sent and not common.busy() and noctalia.string.trim(text) ~= "" then
    sent, warned = true, false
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

local function openWindow()
  common.send({ action = "window" })
  panel.close() -- the window needs the keyboard
end

-- The window of Opensky refuses to control Hyprland while more than one display is on.
local function tooManyDisplays()
  return noctalia.getenv("HYPRLAND_INSTANCE_SIGNATURE") ~= nil and #noctalia.outputs() > 1
end

local function render()
  local mode, reply = noctalia.state.get("mode"), noctalia.state.get("reply")
  local buttons = { button() }
  if not stoppable and not common.busy() then
    table.insert(buttons, 1, {
      glyph = "app-window",
      tooltip = noctalia.tr("window"),
      onClick = function()
        if not tooManyDisplays() then
          return openWindow()
        end
        warned = true
        field += 1 -- the click took the focus from the text field
        render()
      end,
    })
  end
  local children = { common.header("send", "primary", "Opensky", table.unpack(buttons)) }
  local nodes = {}
  local function tip(text)
    table.insert(nodes, ui.label({ text = text, color = "on_surface_variant" }))
  end
  if mode == "listening" then
    tip(noctalia.tr("listening"))
    table.insert(nodes, ui.button({
      text = noctalia.tr("finish"),
      onClick = function()
        common.send({ action = "listen" })
      end,
    }))
  elseif mode == "recording" then
    tip(noctalia.tr("recording"))
  elseif mode == "working" then
    tip(noctalia.tr("continues"))
    tip(noctalia.state.get("status"))
  elseif mode == "question" then
    tip(noctalia.tr("asks"))
  elseif warned and mode ~= "starting" then
    tip(noctalia.tr("one_display"))
    table.insert(nodes, ui.button({ text = noctalia.tr("open_anyway"), onClick = openWindow }))
  elseif mode ~= "starting" then
    if noctalia.getConfig("provider") == "none" then
      tip(noctalia.tr("no_ai"))
    end
    if reply then
      table.insert(nodes, common.reply(reply))
    end
  end
  -- While Opensky works, there is no text field, because it does one request at a time.
  if mode == "starting" or not common.busy() then
    local input = {
      key = "field" .. field,
      value = draft,
      placeholder = noctalia.tr("ask"),
      focus = true,
      onChange = function(text)
        draft = text
      end,
      onSubmit = submit,
      flexGrow = 1,
    }
    table.insert(children, ui.row({ key = "request", gap = 8 }, {
      ui.input(input),
      ui.button({
        glyph = "microphone",
        tooltip = noctalia.tr("speak"),
        enabled = mode ~= "starting",
        onClick = function()
          common.send({ action = "listen" })
        end,
      }),
    }))
  end
  table.insert(children, ui.scroll({ key = "text", flexGrow = 1, gap = 8 }, nodes))
  panel.render(ui.column({ gap = 10, flexGrow = 1 }, children))
end

function onOpen()
  local mode = noctalia.state.get("mode")
  open, sent, stoppable = true, mode == "listening", common.busy()
  warned = false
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
  elseif mode == "listening" then
    sent = true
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
