// A 5 x 7 bitmap font for the profile drawer's labels: the digits, ". - m" for a
// distance ("0.30 mm"), and the few letters the "N pair(s) not measured" caption needs.
// Each glyph is seven rows of five cells above the baseline, "#" lit; "p" alone adds two
// descender rows below it, so a line of text is nine rows tall.

const GLYPHS = {
  "0": [" ### ", "#   #", "#  ##", "# # #", "##  #", "#   #", " ### "],
  "1": ["  #  ", " ##  ", "  #  ", "  #  ", "  #  ", "  #  ", " ### "],
  "2": [" ### ", "#   #", "    #", "   # ", "  #  ", " #   ", "#####"],
  "3": ["#####", "   # ", "  #  ", "   # ", "    #", "#   #", " ### "],
  "4": ["   # ", "  ## ", " # # ", "#  # ", "#####", "   # ", "   # "],
  "5": ["#####", "#    ", "#### ", "    #", "    #", "#   #", " ### "],
  "6": ["  ## ", " #   ", "#    ", "#### ", "#   #", "#   #", " ### "],
  "7": ["#####", "    #", "   # ", "  #  ", " #   ", " #   ", " #   "],
  "8": [" ### ", "#   #", "#   #", " ### ", "#   #", "#   #", " ### "],
  "9": [" ### ", "#   #", "#   #", " ####", "    #", "   # ", " ##  "],
  ".": ["     ", "     ", "     ", "     ", "     ", " ##  ", " ##  "],
  "-": ["     ", "     ", "     ", "#####", "     ", "     ", "     "],
  " ": ["     ", "     ", "     ", "     ", "     ", "     ", "     "],
  "(": ["   # ", "  #  ", " #   ", " #   ", " #   ", "  #  ", "   # "],
  ")": [" #   ", "  #  ", "   # ", "   # ", "   # ", "  #  ", " #   "],
  a: ["     ", "     ", " ### ", "    #", " ####", "#   #", " ####"],
  d: ["    #", "    #", " ## #", "#  ##", "#   #", "#   #", " ####"],
  e: ["     ", "     ", " ### ", "#   #", "#####", "#    ", " ### "],
  i: ["  #  ", "     ", " ##  ", "  #  ", "  #  ", "  #  ", " ### "],
  m: ["     ", "     ", "## # ", "# # #", "# # #", "#   #", "#   #"],
  n: ["     ", "     ", "# ## ", "##  #", "#   #", "#   #", "#   #"],
  o: ["     ", "     ", " ### ", "#   #", "#   #", "#   #", " ### "],
  p: ["     ", "     ", "#### ", "#   #", "#   #", "#   #", "#### ", "#    ", "#    "],
  r: ["     ", "     ", "# ## ", "##  #", "#    ", "#    ", "#    "],
  s: ["     ", "     ", " ####", "#    ", " ### ", "    #", "#### "],
  t: [" #   ", " #   ", "###  ", " #   ", " #   ", " #  #", "  ## "],
  u: ["     ", "     ", "#   #", "#   #", "#   #", "#  ##", " ## #"],
};

export const GLYPH_W = 5;
export const GLYPH_H = 7; // rows above the baseline
export const DESCENDER_H = 2; // rows below it, used only by glyphs that descend
/** Whether `text` has a glyph with rows below the baseline. */
export const descends = (text) => [...text].some((ch) => (GLYPHS[ch]?.length ?? GLYPH_H) > GLYPH_H);

/** The lit cells of `ch` as [col, row] pairs; an unknown character draws as a space. */
export function glyphCells(ch) {
  const rows = GLYPHS[ch] ?? GLYPHS[" "];
  const cells = [];
  for (let r = 0; r < rows.length; r++) for (let c = 0; c < GLYPH_W; c++) if (rows[r][c] === "#") cells.push([c, r]);
  return cells;
}
