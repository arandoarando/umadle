// The letter a key press means for a shortcut, whatever language the keyboard is in. On a Russian,
// Greek, Hebrew... layout `e.key` is that alphabet's letter (W is "ц"), so the key's place on a US
// keyboard decides instead. Latin layouts keep the letter that's printed (Z stays Z on AZERTY).
export function keyOf(e) {
  const key = e.key?.toLowerCase() ?? "";
  if (/^[a-z]$/.test(key)) return key;
  const place = /^Key([A-Z])$/.exec(e.code ?? "")?.[1].toLowerCase();
  if (!place) return key;
  if (key === "process" || key === "unidentified" || (key.length === 1 && key > "\x7f")) return place;
  // Hebrew has punctuation on Q and W. With Ctrl it's left alone: Dvorak's Ctrl+; isn't an undo.
  return key.length === 1 && !e.ctrlKey && !e.metaKey ? place : key;
}
