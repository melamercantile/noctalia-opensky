--!nonstrict
-- Starts bridge.js, sends it the messages of the panels, and turns its events into the state
-- that the icon and the panels show.
local common = require("./common.luau")

-- The bridge that runs now: its settings, the messages for it, its address and its key.
local bridge = nil
-- opensky-cli does not draw the labels of the AI. They go below the answer.
local marks = {}
-- The person stopped the request, and needs no message about that.
local stopped = false

local function setMode(mode)
  noctalia.state.set("mode", mode)
end

local function showMessage()
  if noctalia.state.get("open") ~= "message" then
    noctalia.togglePanel(common.id .. ":message")
  end
end

local function finish(text, problem)
  local quiet = stopped or noctalia.state.get("open") == "panel"
  noctalia.state.set("reply", { text = text .. table.concat(marks), problem = problem })
  setMode(if quiet then "idle" else "answer")
  noctalia.state.set("question", nil)
  if not quiet then
    showMessage()
  end
end

-- The program is gone.
local function ended()
  local text = noctalia.tr(if bridge.address then "error.ended" else "error.start")
  if not bridge.address and bridge.cause then
    text ..= "\n" .. bridge.cause
  end
  bridge = nil
  if common.busy() then
    finish(text, true)
  end
end

-- One message at a time, so that they stay in order.
local function flush(to)
  if to.sending or not to.address or #to.queue == 0 then
    return
  end
  local message = table.remove(to.queue, 1)
  to.sending = true
  noctalia.http({
    url = to.address,
    method = "POST",
    headers = { "Authorization: Bearer " .. to.key },
    body = noctalia.json.encode(message),
  }, function(response)
    to.sending = false
    if not response.ok then
      if to == bridge then
        ended()
      end
      return
    end
    -- Opensky has the request, so the panel closes. A problem can be faster than this reply.
    if message.action == "ask" and noctalia.state.get("mode") == "starting" then
      setMode("working")
    end
    flush(to)
  end)
end

local function receive(event)
  if event.type == "ready" then
    bridge.address, bridge.key = event.address, event.key
    flush(bridge)
  elseif event.type == "mode" then
    -- After Stop, the request already ended before this event.
    if common.busy() then
      setMode(event.mode)
    end
  elseif event.type == "heard" then
    noctalia.state.set("status", "“" .. event.text .. "”")
    setMode("working")
  elseif event.type == "status" then
    noctalia.state.set("status", event.text)
  elseif event.type == "mark" then
    local place = { text = event.text or event.action, x = event.x // 10, y = event.y // 10 }
    table.insert(marks, "\n- " .. noctalia.tr("mark", place))
  elseif event.type == "question" then
    noctalia.state.set("question", event)
    setMode("question")
    showMessage()
  elseif event.type == "answered" then
    noctalia.state.set("question", nil)
    -- After Stop, the request already ended before this event.
    if noctalia.state.get("mode") == "question" then
      setMode("working")
    end
  elseif event.type == "done" then
    finish(if event.code then noctalia.tr("done." .. event.code, { file = event.file or "" }) else event.text)
  elseif event.type == "error" then
    finish(if event.code then noctalia.tr("error." .. event.code) else event.message, true)
  elseif event.type == "closed" then
    ended()
  end
end

local function setting(key)
  return noctalia.string.trim(noctalia.getConfig(key))
end

local function quote(text)
  return "'" .. string.gsub(text, "'", "'\\''") .. "'"
end

local function programName()
  local program = setting("program")
  return if string.sub(program, 1, 1) == "~" then noctalia.expandPath(program) else program
end

-- The window of Opensky has the functions that this plugin does not have. Hyprland would put it
-- into the layout like each other window, so it gets the rules from Opensky's own example. They
-- are only in the memory of Hyprland.
local RULES = [[
hl.window_rule({ name = "opensky-bar", match = { title = "^Opensky$" }, float = true, pin = true,
  move = { "monitor_w * 0.5 - window_w * 0.5", 40 } })
hl.window_rule({ name = "opensky-annotations", match = { title = "^Opensky Overlay$" }, float = true,
  no_focus = true, no_initial_focus = true, move = { 0, 0 }, size = { "monitor_w", "monitor_h" } })
hl.window_rule({ name = "opensky-plain", match = { title = "^Opensky( Overlay)?$" },
  border_size = 0, no_shadow = true, no_blur = true })
]]
local function openWindow()
  local program = programName()
  noctalia.runAsync({ "hyprctl", "eval", RULES }, function()
    if not noctalia.runAsync({ program }) then
      finish(noctalia.tr("error.start"), true)
    end
  end)
end

-- Starts a bridge, if none runs with the present settings.
local function start()
  local program, provider = programName(), setting("provider")
  local first = {
    action = "start",
    provider = if provider == "none" then "" else provider,
    model = setting("model"),
    apiKey = setting("api_key"),
    address = setting("address"),
    instructions = setting("instructions"),
    language = setting("language"),
    slow = noctalia.getConfig("slow"),
    ask = noctalia.getConfig("ask_first"),
  }
  local settings = program .. "\n" .. noctalia.json.encode(first)
  if bridge and bridge.settings == settings then
    return
  elseif bridge then
    table.insert(bridge.queue, { action = "quit" })
    flush(bridge)
  end
  local this = { settings = settings, queue = { first } }
  bridge = this
  -- The command of the AUR package "opensky" cannot run a script, but its Electron can. Only this
  -- package has the file here.
  local find = if program == "opensky" then "[ ! -f /usr/lib/opensky/app.asar ] || program=electron; " else ""
  -- runStream does not tell the end of the program, so the last line does.
  local command = "program="
    .. quote(program)
    .. "; "
    .. find
    .. 'ELECTRON_RUN_AS_NODE=1 "$program" '
    .. quote(noctalia.pluginDir() .. "/bridge.js")
    .. [[ 2>&1; echo '{"type":"closed"}']]
  noctalia.runStream(command, function(line)
    local event = noctalia.json.decode(line)
    if bridge ~= this then
      return
    elseif type(event) == "table" then
      receive(event)
    elseif not this.cause and noctalia.string.trim(line) ~= "" then
      this.cause = string.sub(line, 1, 300) -- an error of the system, if Opensky does not start
    end
  end)
end

local function handle(message)
  if message.action == "window" then
    return openWindow()
  elseif message.action == "ask" or (message.action == "listen" and not common.busy()) then
    marks, stopped = {}, false
    noctalia.state.set("status", "")
    setMode("starting")
    start()
  elseif not bridge or not common.busy() then
    return
  elseif message.action == "stop" or (message.action == "answer" and not message.allow) then
    stopped = true
  end
  table.insert(bridge.queue, message)
  flush(bridge)
end

noctalia.state.watch("send", handle)

-- For shortcuts: noctalia msg plugin melamercantile/opensky:link all stop (or voice)
function onIpc(event)
  if event == "stop" then
    handle({ action = "stop" })
  elseif event == "voice" then
    local mode = noctalia.state.get("mode")
    if mode == "listening" or not common.busy() then
      if noctalia.state.get("open") ~= "panel" then
        noctalia.togglePanel(common.id .. ":panel")
      end
      handle({ action = "listen" })
    end
  end
end

-- Without this function, a change of the settings starts the service again, also during a
-- request. The next request uses the new settings.
function onConfigChanged() end

-- Noctalia does not close a panel completely if its display goes away. Then the next click on
-- the icon would do nothing.
function onOutputsChanged()
  local open = noctalia.state.get("open")
  if open then
    noctalia.state.set("open", nil)
    noctalia.runAsync({ "noctalia", "msg", "panel-close", common.id .. ":" .. open })
  end
end

setMode("idle")
noctalia.state.set("question", nil)
