--!nonstrict
-- Opens for a question, an answer or a problem. It never takes the keyboard, so a key that
-- was for a window cannot allow a click.
local common = require("./common.luau")

local open = false
local closeAt = 0 -- an answer closes at this time
local ticks = 0 -- the seconds since the panel or the question changed

-- The state changes before the animation of the panel ends, because the next message can come
-- in that time.
local function close()
  open = false
  noctalia.state.set("open", nil)
  panel.close()
end

local function dismiss()
  noctalia.state.set("mode", "idle")
  close()
end

local function question(shown)
  local function button(name, variant, allow)
    return ui.button({
      key = name,
      text = noctalia.tr(name),
      variant = variant,
      flexGrow = 1,
      -- The panel opens by itself, so a click for a window can come here in the first second.
      enabled = not allow or ticks >= 2,
      onClick = function()
        common.send({ action = "answer", id = shown.id, allow = allow })
      end,
    })
  end
  local nodes = {}
  for _, step in ipairs(shown.steps) do
    table.insert(nodes, ui.label({ text = step.text }))
    if step.picture then
      table.insert(nodes, ui.image({ path = step.picture, width = 400, height = 160, radius = 8 }))
    end
  end
  local hint = noctalia.tr("no_answer", { seconds = shown.ms // 1000 })
  table.insert(nodes, ui.label({ text = hint, fontSize = 12, color = "on_surface_variant" }))
  -- The buttons are in the scroll area, so a person sees the end of a long text before them.
  table.insert(nodes, ui.row({ gap = 8 }, {
    button("refuse", "secondary", false),
    button("allow", "primary", true),
  }))
  return nodes
end

local function render()
  local shown, reply = noctalia.state.get("question"), noctalia.state.get("reply")
  local header, nodes
  if shown then
    header = common.header("hand-stop", "error", noctalia.tr("asks"), {
      glyph = "player-stop",
      tooltip = noctalia.tr("stop"),
      onClick = function()
        common.send({ action = "stop" })
      end,
    })
    nodes = question(shown)
  elseif noctalia.state.get("mode") == "answer" then
    local close_button = { glyph = "x", tooltip = noctalia.tr("close"), onClick = dismiss }
    if reply.problem then
      header = common.header("alert-triangle", "error", noctalia.tr("problem"), close_button)
    else
      header = common.header("message", "primary", noctalia.tr("answer"), close_button)
    end
    nodes = { common.reply(reply) }
  else
    return close()
  end
  panel.render(ui.column({ gap = 10, flexGrow = 1 }, {
    header,
    ui.scroll({ key = if shown then shown.id else "reply", flexGrow = 1, gap = 8 }, nodes),
  }))
end

local function changed()
  if open then
    ticks = 0
    render()
  end
end

-- Each second.
function update()
  ticks += 1
  if ticks == 2 then
    render() -- now Allow is active
  elseif not noctalia.state.get("question") and noctalia.nowMs() > closeAt then
    close()
  end
end

function onOpen()
  open = true
  noctalia.state.set("open", "message")
  -- The time to read the answer, but at most two minutes.
  local reply = noctalia.state.get("reply")
  closeAt = noctalia.nowMs() + math.min(8000 + 60 * (if reply then #reply.text else 0), 120000)
  panel.setWantsSecondTicks(true)
  changed()
end

function onClose()
  open = false
  if noctalia.state.get("open") == "message" then
    noctalia.state.set("open", nil)
  end
  -- Noctalia shows the last content first when the panel opens again.
  panel.render(ui.column({}, {}))
end

noctalia.state.watch("question", changed)
noctalia.state.watch("mode", changed)
