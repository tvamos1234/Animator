//// Animator -- an application for program-generated drawings.

import builtins
import data
import drawing
import editor
import errors
import gleam/float
import gleam/int
import gleam/list
import gleam/result
import gleam/string
import lustre
import lustre/attribute as attr
import lustre/effect.{type Effect}
import lustre/element.{type Element}
import lustre/element/html
import lustre/event
import parser
import render
import shape.{type Path}

/// Your app's public address, once you've deployed it in Problem 13, such as
/// "https://your-username.github.io/animator/".
pub const public_url = "https://tvamos1234.github.io/Animator/"

/// Set to True if you would like your app's URL included in the course gallery.
pub const include_app_in_gallery = False

/// A link to your video from Problem 14, which anyone with the link can watch.
pub const video_url = ""

/// Set to True if you would like your video included in the course gallery.
pub const include_video_in_gallery = False

// Interpreter program, not Gleam. shape_slider is the radius slider, 0 to 10.
// Four spirals share a turn; a larger slider scales every radius up.
const default_code = "fn draw(shape_slider: Int) -> List(Path) {
  let steps = 128
  list.flatten([
    spiral(0, steps, 0, shape_slider),
    spiral(0, steps, 16, shape_slider),
    spiral(0, steps, 32, shape_slider),
    spiral(0, steps, 48, shape_slider),
  ])
}

fn spiral(i: Int, n: Int, offset: Int, scale: Int) -> List(Path) {
  case i == n {
    True -> []
    False -> {
      let t = i / 4
      [
        Path(Line(spot(i, offset, scale), spot(i + 1, offset, scale)), t, t + 2, 2),
        ..spiral(i + 1, n, offset, scale)
      ]
    }
  }
}

// radius = step * scale / 3, so slider 0 collapses to the origin and 10
// reaches a bit under the edge of the canvas (coordinates run to 500).
fn spot(i: Int, offset: Int, scale: Int) -> Point {
  let radius = i * scale / 3
  let d = direction({ i + offset } % 64)
  Point(d.x * radius / 1000, d.y * radius / 1000)
}

fn direction(i: Int) -> Point {
  case i % 64 {
    0 -> Point(1000, 0)
    1 -> Point(995, 98)
    2 -> Point(981, 195)
    3 -> Point(957, 290)
    4 -> Point(924, 383)
    5 -> Point(882, 471)
    6 -> Point(831, 556)
    7 -> Point(773, 634)
    8 -> Point(707, 707)
    9 -> Point(634, 773)
    10 -> Point(556, 831)
    11 -> Point(471, 882)
    12 -> Point(383, 924)
    13 -> Point(290, 957)
    14 -> Point(195, 981)
    15 -> Point(98, 995)
    16 -> Point(0, 1000)
    17 -> Point(-98, 995)
    18 -> Point(-195, 981)
    19 -> Point(-290, 957)
    20 -> Point(-383, 924)
    21 -> Point(-471, 882)
    22 -> Point(-556, 831)
    23 -> Point(-634, 773)
    24 -> Point(-707, 707)
    25 -> Point(-773, 634)
    26 -> Point(-831, 556)
    27 -> Point(-882, 471)
    28 -> Point(-924, 383)
    29 -> Point(-957, 290)
    30 -> Point(-981, 195)
    31 -> Point(-995, 98)
    32 -> Point(-1000, 0)
    33 -> Point(-995, -98)
    34 -> Point(-981, -195)
    35 -> Point(-957, -290)
    36 -> Point(-924, -383)
    37 -> Point(-882, -471)
    38 -> Point(-831, -556)
    39 -> Point(-773, -634)
    40 -> Point(-707, -707)
    41 -> Point(-634, -773)
    42 -> Point(-556, -831)
    43 -> Point(-471, -882)
    44 -> Point(-383, -924)
    45 -> Point(-290, -957)
    46 -> Point(-195, -981)
    47 -> Point(-98, -995)
    48 -> Point(0, -1000)
    49 -> Point(98, -995)
    50 -> Point(195, -981)
    51 -> Point(290, -957)
    52 -> Point(383, -924)
    53 -> Point(471, -882)
    54 -> Point(556, -831)
    55 -> Point(634, -773)
    56 -> Point(707, -707)
    57 -> Point(773, -634)
    58 -> Point(831, -556)
    59 -> Point(882, -471)
    60 -> Point(924, -383)
    61 -> Point(957, -290)
    62 -> Point(981, -195)
    63 -> Point(995, -98)
    _ -> Point(1000, 0)
  }
}
"

// ── Model ──────────────────────────────────────────────────────────────────────

// Speed slider ends. Left is negative (play backward); right is faster than
// normal, which Gradescope checks is above 1.
const speed_min = -1.0

const speed_max = 2.0

pub type Model {
  Model(
    // The code in the editor.
    source: String,
    // Whether the code editor is shown.
    code_open: Bool,
    // Empty when the drawing ran; otherwise the error to show.
    output: String,
    // Radius control passed to draw as shape_slider. Range is 0 to 10.
    shape_slider: Int,
    // Playback rate for the speed slider. 1 is normal. Not applied while paused.
    speed: Float,
    // False while the pause button is holding the clock still.
    playing: Bool,
    // Timeline position, 0 at the start and 100 when the last path finishes.
    progress: Int,
    // True while the timeline thumb is being dragged, so the clock doesn't fight it.
    scrubbing: Bool,
    // Named drawings. The open one's source is `source`.
    library: data.Library,
    // Points from balls that have come to rest in a bin.
    score: Int,
  )
}

pub type Msg {
  SetCode(String)
  SetShape(String)
  SetSpeed(String)
  Seek(String)
  ScrubEnd
  Clock(Int)
  ResetClock
  PlayPause
  SelectDrawing(String)

  // Layout controls
  ToggleCode
}

// ── Init ───────────────────────────────────────────────────────────────────────

pub fn init(_flags: Nil) -> #(Model, Effect(Msg)) {
  let library = data.load()
  let source = data.source(library)
  #(
    Model(
      source: source,
      code_open: True,
      output: "",
      shape_slider: 5,
      speed: 1.0,
      playing: True,
      progress: 0,
      scrubbing: False,
      library: library,
      score: 0,
    ),
    // Effects that happen automatically at the start go here.
    effect.batch([
      editor.mount(source, SetCode),
      effect.from(fn(dispatch) { dispatch(SetCode(source)) }),
      effect.from(fn(dispatch) {
        render.watch_clock(fn(percent) { dispatch(Clock(percent)) })
      }),
    ]),
  )
}

// Parse and evaluate a draw function at the given shape-slider value, returning
// the rendered paths on success, or a human-readable message on failure.
fn run_source(shape_slider: Int, source: String) -> Result(List(Path), String) {
  case parser.parse_program(source, builtins.global_frame()) {
    Error(msg) -> Error(msg)
    Ok(program) ->
      drawing.try_draw(shape_slider, program)
      // Convert Error(EvalError) to Error(String) with a useful error message.
      |> result.map_error(errors.error_message)
  }
}

// ── Update ─────────────────────────────────────────────────────────────────────

pub fn update(model: Model, msg: Msg) -> #(Model, Effect(Msg)) {
  case msg {
    ToggleCode -> #(Model(..model, code_open: !model.code_open), effect.none())

    // Every edit re-runs draw and replaces the animation, including an empty
    // or unchanged drawing. Restart so the new paths play from the beginning.
    // Every edit is written into the open drawing and localStorage immediately,
    // including code that does not parse.
    SetCode(text) -> {
      let library = data.put_source(model.library, text)
      data.save(library)
      let output = show_drawing(model.shape_slider, text, True)
      #(
        Model(
          ..model,
          source: text,
          library: library,
          output: output,
          progress: 0,
          score: render.current_score(),
        ),
        effect.none(),
      )
    }

    SelectDrawing(name) ->
      case name {
        "" -> create_drawing(model)
        name -> {
          let saved = data.put_source(model.library, model.source)
          case data.focus(saved, name) {
            Ok(library) -> show_library(model, library)
            Error(_) -> #(model, effect.none())
          }
        }
      }

    // The radius slider changes the spirals without replaying the clock, so a
    // finished drawing stays finished at the new size. It does not touch speed.
    SetShape(raw) -> {
      let shape_slider = slider_value(raw, model.shape_slider)
      let output = show_drawing(shape_slider, model.source, False)
      #(
        Model(
          ..model,
          shape_slider: shape_slider,
          output: output,
          score: render.current_score(),
        ),
        effect.none(),
      )
    }

    // Speed changes the clock rate only. The drawing itself stays as it is.
    SetSpeed(raw) -> {
      let speed = speed_value(raw, model.speed)
      render.set_speed(speed)
      #(
        Model(..model, speed: speed, playing: speed != 0.0),
        effect.none(),
      )
    }

    Seek(raw) -> {
      let progress = progress_value(raw, model.progress)
      render.set_clock_fraction(int.to_float(progress) /. 100.0)
      #(
        Model(
          ..model,
          progress: progress,
          scrubbing: True,
          score: render.current_score(),
        ),
        effect.none(),
      )
    }

    ScrubEnd -> #(Model(..model, scrubbing: False), effect.none())

    Clock(percent) -> {
      let score = render.current_score()
      case model.scrubbing || percent == model.progress && score == model.score {
        True -> #(model, effect.none())
        False -> #(
          Model(..model, progress: percent, score: score),
          effect.none(),
        )
      }
    }

    ResetClock -> {
      render.reset_clock()
      #(Model(..model, progress: 0, score: render.current_score()), effect.none())
    }

    PlayPause ->
      case model.playing {
        True -> {
          render.set_speed(0.0)
          #(Model(..model, playing: False), effect.none())
        }
        False -> {
          // A finished drawing stays on its last frame until the clock restarts.
          case model.progress >= 100 {
            True -> render.reset_clock()
            False -> Nil
          }
          render.set_speed(model.speed)
          #(
            Model(
              ..model,
              playing: True,
              progress: case model.progress >= 100 {
                True -> 0
                False -> model.progress
              },
              score: render.current_score(),
            ),
            effect.none(),
          )
        }
      }
  }
}

// Push the drawing for this slider value onto the canvas. Returns the error
// message, or "" when draw succeeded. set_drawing runs for failures too, with
// an empty drawing, so an edit that does not produce paths still updates it.
fn show_drawing(shape_slider: Int, source: String, restart: Bool) -> String {
  let #(message, paths) = case run_source(shape_slider, source) {
    Ok(paths) -> #("", paths)
    Error(msg) -> #(msg, [])
  }
  render.set_drawing(list.map(paths, fn(path) { render.render_path(path, "#e8d8b0") }))
  case restart {
    True -> render.reset_clock()
    False -> Nil
  }
  message
}

// Open a library: draw its current source (or show the error and draw nothing)
// and replace the editor text.
fn show_library(model: Model, library: data.Library) -> #(Model, Effect(Msg)) {
  let source = data.source(library)
  data.save(library)
  let output = show_drawing(model.shape_slider, source, True)
  #(
    Model(
      ..model,
      library: library,
      source: source,
      output: output,
      progress: 0,
      score: render.current_score(),
    ),
    editor.mount(source, SetCode),
  )
}

fn create_drawing(model: Model) -> #(Model, Effect(Msg)) {
  case string.trim(data.prompt_drawing_name()) {
    "" -> #(model, effect.none())
    name -> {
      let saved = data.put_source(model.library, model.source)
      let library = case data.focus(saved, name) {
        Ok(existing) -> existing
        Error(_) -> data.add(saved, name, default_code)
      }
      show_library(model, library)
    }
  }
}

fn slider_value(raw: String, fallback: Int) -> Int {
  case int.parse(raw) {
    Ok(n) -> case n < 0 {
      True -> 0
      False -> case n > 10 {
        True -> 10
        False -> n
      }
    }
    Error(_) -> fallback
  }
}

fn speed_value(raw: String, fallback: Float) -> Float {
  // A range input reports whole ends as "-1" and "2", which float.parse rejects
  // because they have no decimal point.
  let parsed = case float.parse(raw) {
    Ok(n) -> Ok(n)
    Error(_) ->
      case int.parse(raw) {
        Ok(n) -> Ok(int.to_float(n))
        Error(_) -> Error(Nil)
      }
  }
  case parsed {
    Ok(n) -> case n <. speed_min {
      True -> speed_min
      False -> case n >. speed_max {
        True -> speed_max
        False -> n
      }
    }
    Error(_) -> fallback
  }
}

fn progress_value(raw: String, fallback: Int) -> Int {
  case int.parse(raw) {
    Ok(n) -> case n < 0 {
      True -> 0
      False -> case n > 100 {
        True -> 100
        False -> n
      }
    }
    Error(_) -> fallback
  }
}

// One decimal place, so the speed slider's value stays stable as it is dragged.
fn format_speed(speed: Float) -> String {
  let tenths = float.round(speed *. 10.0)
  let sign = case tenths < 0 {
    True -> "-"
    False -> ""
  }
  let abs = int.absolute_value(tenths)
  sign <> int.to_string(abs / 10) <> "." <> int.to_string(abs % 10)
}

// ── View ──────────────────────────────────────────────────────────────────
//
// Two side-by-side panes: the code editor on the left and its rendered output on
// the right. The code column can be hidden to expand the right pane.

pub fn view(model: Model) -> Element(Msg) {
  let app_class = case model.code_open {
    True -> "app"
    False -> "app code-hidden"
  }
  // The code column still exists even when hidden (CSS collapses it) so the
  // mounted CodeMirror editor keeps its state across show/hide.
  html.div([attr.class(app_class)], [
    html.div([attr.class("code-col")], [
      view_library(model),
      view_controls(model),
      editor.view_panel(ToggleCode),
    ]),
    view_anim(model),
  ])
}

fn view_library(model: Model) -> Element(Msg) {
  let drawing_options =
    list.map(model.library.drawings, fn(drawing) {
      let #(name, _) = drawing
      html.option(
        [attr.value(name), attr.selected(name == model.library.open)],
        name,
      )
    })
  html.div([attr.class("library-bar")], [
    html.span([attr.class("library-label")], [html.text("drawing")]),
    html.select(
      [
        attr.attribute("data-test-id", "drawing-select"),
        attr.value(model.library.open),
        event.on_change(SelectDrawing),
      ],
      list.append(drawing_options, [
        html.option([attr.value("")], "New drawing…"),
      ]),
    ),
  ])
}

fn view_anim(model: Model) -> Element(Msg) {
  html.div([attr.class("canvas-area")], [
    view_score(model),
    view_reveal_code(model),
    html.canvas([attr.id("animation-canvas"), attr.class("canvas")]),
    view_error(model),
  ])
}

fn view_score(model: Model) -> Element(Msg) {
  html.div([attr.class("scoreboard")], [
    html.span([], [html.text("Your Score: ")]),
    html.span([attr.class("score-value")], [html.text(int.to_string(model.score))]),
  ])
}

fn view_error(model: Model) -> Element(Msg) {
  case model.output {
    "" -> element.none()
    msg -> html.pre([attr.class("draw-error")], [html.text(msg)])
  }
}

fn view_controls(model: Model) -> Element(Msg) {
  let play_label = case model.playing {
    True -> "Pause"
    False -> "Play"
  }
  html.div([attr.class("transport")], [
    html.div([attr.class("transport-actions")], [
      html.button(
        [
          attr.type_("button"),
          attr.class("transport-btn"),
          event.on_click(ResetClock),
        ],
        [html.text("Reset")],
      ),
      html.button(
        [
          attr.type_("button"),
          attr.class("transport-btn transport-btn-play"),
          event.on_click(PlayPause),
        ],
        [html.text(play_label)],
      ),
    ]),
    control_row("time", "time", int.to_string(model.progress) <> "%", [
      attr.type_("range"),
      attr.min("0"),
      attr.max("100"),
      attr.step("1"),
      attr.value(int.to_string(model.progress)),
      event.on_input(Seek),
      event.on_change(fn(_) { ScrubEnd }),
      event.on_mouse_up(ScrubEnd),
      event.on_blur(ScrubEnd),
    ]),
    control_row("radius", "radius", int.to_string(model.shape_slider), [
      attr.type_("range"),
      attr.min("0"),
      attr.max("10"),
      attr.step("1"),
      attr.value(int.to_string(model.shape_slider)),
      attr.attribute("data-test-id", "shape-slider"),
      event.on_input(SetShape),
    ]),
    control_row("speed", "speed", format_speed(model.speed), [
      attr.type_("range"),
      attr.min("-1"),
      attr.max("2"),
      attr.step("0.1"),
      attr.value(format_speed(model.speed)),
      attr.attribute("data-test-id", "speed-slider"),
      event.on_input(SetSpeed),
    ]),
  ])
}

fn control_row(
  label: String,
  class_name: String,
  value: String,
  input_attrs: List(attr.Attribute(Msg)),
) -> Element(Msg) {
  html.div([attr.class("transport-row")], [
    html.span([attr.class("transport-label")], [html.text(label)]),
    html.input([attr.class(class_name), ..input_attrs]),
    html.span([attr.class("transport-value")], [html.text(value)]),
  ])
}

// The button that brings the code column back, overlaid on the top-left of the
// right pane. Nothing is rendered while the column is already showing (its own
// header holds the button that hides it).
fn view_reveal_code(model: Model) -> Element(Msg) {
  case model.code_open {
    True -> element.none()
    False ->
      html.button(
        [
          attr.class("icon-btn reveal-code"),
          attr.attribute("title", "Show code"),
          event.on_click(ToggleCode),
        ],
        [html.text("⟩")],
      )
  }
}

// ── Main ───────────────────────────────────────────────────────────────────────

pub fn main() -> Nil {
  let app = lustre.application(init, update, view)
  let assert Ok(_) = lustre.start(app, "#app", Nil)
  Nil
}
