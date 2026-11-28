//// The library of saved drawings. A drawing is a name and the source of its draw
//// function.

import examples
import gleam/int
import gleam/list
import gleam/result
import gleam/string

// ── localStorage (data_ffi.mjs) ───────────────────────────────────────────────

/// The string stored in localStorage under key, or an Error if there isn't one.
@external(javascript, "./data_ffi.mjs", "storageGet")
pub fn storage_get(key: String) -> Result(String, Nil)

/// Store value in localStorage under key, replacing anything already there. If that
/// isn't possible, this logs the reason to the browser console.
@external(javascript, "./data_ffi.mjs", "storageSet")
pub fn storage_set(key: String, value: String) -> Nil

// ── The new-drawing prompt (data_ffi.mjs) ─────────────────────────────────────

/// Prompt the user to name a new drawing; "" (empty string) means they
/// cancelled or left it blank.
@external(javascript, "./data_ffi.mjs", "promptDrawingName")
pub fn prompt_drawing_name() -> String

// One localStorage entry holds the whole library. Each name and source is stored
// with its length in front of the raw text, so quotes, backslashes, line breaks,
// and non-English letters are saved exactly as typed.
const storage_key = "animator.drawings"

pub type Library {
  Library(drawings: List(#(String, String)), open: String)
}

/// The saved library, or the built-in examples when nothing is stored yet or the
/// stored text can't be read.
pub fn load() -> Library {
  case storage_get(storage_key) {
    Ok(raw) ->
      case decode(raw) {
        Ok(library) -> library
        Error(_) -> examples_library()
      }
    Error(_) -> examples_library()
  }
}

/// Write the library, including every drawing's source, under one key.
pub fn save(library: Library) -> Nil {
  storage_set(storage_key, encode(library))
}

/// The source of the drawing that is open.
pub fn source(library: Library) -> String {
  case list.find(library.drawings, fn(drawing) { drawing.0 == library.open }) {
    Ok(#(_, source)) -> source
    Error(_) -> ""
  }
}

/// Replace the open drawing's source, leaving the other drawings as they are.
pub fn put_source(library: Library, source: String) -> Library {
  let drawings =
    list.map(library.drawings, fn(drawing) {
      let #(name, existing) = drawing
      case name == library.open {
        True -> #(name, source)
        False -> #(name, existing)
      }
    })
  Library(..library, drawings: drawings)
}

/// Make `name` the open drawing, if the library has one by that name.
pub fn focus(library: Library, name: String) -> Result(Library, Nil) {
  case list.find(library.drawings, fn(drawing) { drawing.0 == name }) {
    Ok(_) -> Ok(Library(..library, open: name))
    Error(_) -> Error(Nil)
  }
}

/// Add a drawing and open it. If that name is already used, open the existing
/// drawing instead of replacing its source.
pub fn add(library: Library, name: String, source: String) -> Library {
  case focus(library, name) {
    Ok(existing) -> existing
    Error(_) ->
      Library(
        drawings: list.append(library.drawings, [#(name, source)]),
        open: name,
      )
  }
}

fn examples_library() -> Library {
  let assert [#(name, _), ..] = examples.all
  Library(drawings: examples.all, open: name)
}

fn encode(library: Library) -> String {
  counted(library.open)
  <> int.to_string(list.length(library.drawings))
  <> "\n"
  <> list.fold(library.drawings, "", fn(acc, drawing) {
    let #(name, source) = drawing
    acc <> counted(name) <> counted(source)
  })
}

fn counted(text: String) -> String {
  int.to_string(string.length(text)) <> "\n" <> text
}

fn decode(raw: String) -> Result(Library, Nil) {
  use #(open, rest) <- result.try(take_counted(raw))
  use #(count_text, rest) <- result.try(string.split_once(rest, "\n"))
  use count <- result.try(int.parse(count_text))
  use #(drawings, rest) <- result.try(take_drawings(rest, count))
  let names = list.map(drawings, fn(drawing) { drawing.0 })
  let open_known = list.contains(names, open)
  let names_unique = list.length(list.unique(names)) == list.length(names)
  case rest == "" && count > 0 && open_known && names_unique {
    True -> Ok(Library(drawings: drawings, open: open))
    False -> Error(Nil)
  }
}

fn take_drawings(
  rest: String,
  count: Int,
) -> Result(#(List(#(String, String)), String), Nil) {
  case count < 0 {
    True -> Error(Nil)
    False ->
      case count {
        0 -> Ok(#([], rest))
        _ -> {
          use #(name, rest) <- result.try(take_counted(rest))
          use #(source, rest) <- result.try(take_counted(rest))
          use #(drawings, rest) <- result.try(take_drawings(rest, count - 1))
          case name == "" {
            True -> Error(Nil)
            False -> Ok(#([#(name, source), ..drawings], rest))
          }
        }
      }
  }
}

// Read a grapheme count, a newline, and then exactly that many graphemes.
// The remainder is sliced by graphemes too: drop_start measures UTF-8 bytes and
// shifts the rest of the text when a drawing contains non-English letters.
fn take_counted(rest: String) -> Result(#(String, String), Nil) {
  use #(len_text, after) <- result.try(string.split_once(rest, "\n"))
  use n <- result.try(int.parse(len_text))
  case n >= 0 && string.length(after) >= n {
    True ->
      Ok(#(
        string.slice(after, 0, n),
        string.slice(after, n, string.length(after) - n),
      ))
    False -> Error(Nil)
  }
}
