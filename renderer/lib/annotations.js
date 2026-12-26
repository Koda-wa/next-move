// Comments and NAGs of the main line. chess.js drops NAGs, reads only one comment per move
// and prints no NAGs, so they are read from and written to the PGN text here.

// Tag pairs are matched only so that nothing inside their values is taken for movetext.
const TOKEN = /(\[\s*\w+\s*"(?:\\.|[^"\\])*"\s*\])|\{([^}]*)\}|;([^\r\n]*)|(\()|(\))|(\$\d+)|1-0|0-1|1\/2-1\/2|\d+\s*\.+|([^\s(){};$.!?*[\]"]+)([!?]*)/g;
const SUFFIX_NAGS = { '!': '$1', '?': '$2', '!!': '$3', '??': '$4', '!?': '$5', '?!': '$6' };
const RESULT = /^(1-0|0-1|1\/2-1\/2)$/;
const LINE_WIDTH = 80;

const join = (before, after) => (before ? `${before} ${after}` : after);
// A closing brace (possible in a ";" comment) would end the comment when written back.
const cleanComment = text => text.replace(/[\r\n]+/g, ' ').replace(/\}/g, ']').trim();

/**
 * Splits PGN text into `text` without any comment or NAG, the comment before the first move,
 * and one `{ comment?, nags? }` per main line move. Comments inside variations are dropped.
 */
export function readAnnotations(pgn) {
  let intro = '';
  let depth = 0;
  const notes = [];
  const addNag = nag => { const note = notes.at(-1); if (note) note.nags = [...(note.nags ?? []), nag]; };
  const addComment = raw => {
    const comment = cleanComment(raw);
    if (!comment) return;
    const note = notes.at(-1);
    if (note) note.comment = join(note.comment, comment);
    else intro = join(intro, comment);
  };

  const text = pgn.replace(TOKEN, (token, tag, brace, rest, open, close, nag, word, suffix) => {
    const comment = brace ?? rest;
    if (open) depth += 1;
    else if (close) depth -= 1;
    else if (depth === 0) {
      if (comment !== undefined) addComment(comment);
      else if (nag) addNag(nag);
      else if (word && !RESULT.test(token)) {
        notes.push({});
        if (SUFFIX_NAGS[suffix]) addNag(SUFFIX_NAGS[suffix]);
      }
    }
    return comment !== undefined || nag ? ' ' : token;
  });
  return { text, intro, notes };
}

// Only spaces become line breaks, which readers turn back into spaces.
const wrap = text => text.replace(
  new RegExp(`(.{1,${LINE_WIDTH}}|[^ ]+)( |$)`, 'g'),
  (_, line, space) => (space ? `${line}\n` : line),
);

/** Adds the annotations of `intro` and `moves` to a PGN whose movetext is on its last line. */
export function writeAnnotations(pgn, intro, moves) {
  const start = pgn.lastIndexOf('\n') + 1;
  const tokens = pgn.slice(start).split(' ').filter(Boolean);
  const braced = comment => (comment ? [`{${comment}}`] : []);
  let ply = 0;
  const body = tokens.flatMap(token => {
    // After the last move comes the result, which can have several words, like "1/2 - 1/2".
    if (ply === moves.length || token.endsWith('.')) return [token];
    const { nags = [], comment } = moves[ply++];
    return [token, ...nags, ...braced(comment)];
  });
  return pgn.slice(0, start) + wrap([...braced(intro), ...body].join(' '));
}
