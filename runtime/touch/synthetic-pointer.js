'use strict';
/**
 * Browser side of remotePointerBackend — install in the APP (webview / web page) and call
 * from your remote-control channel, e.g. a `ui.pointer {type, x, y}` command:
 *
 *   const { syntheticPointer } = require('ikt-tools/runtime/touch/synthetic-pointer');
 *   handlers['ui.pointer'] = ({ type, x, y }) => ({ success: true, data: syntheticPointer(type, x, y) });
 *
 * Dispatches pointer + mouse events at document.elementFromPoint, bubbling, so React's root
 * listeners, dnd-kit's PointerSensor (document-level move/up after activation) and plain
 * onClick / onDoubleClick handlers see them as they see a real pointer. Coordinates are the
 * viewport's CSS pixels — what getBoundingClientRect reports.
 */

let pressed = null;

function fire(el, type, x, y, buttons) {
  const init = {
    bubbles: true, cancelable: true, composed: true,
    clientX: x, clientY: y, screenX: x, screenY: y,
    button: 0, buttons, view: window,
  };
  const ev = type.startsWith('pointer')
    ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true })
    : new MouseEvent(type, { ...init, detail: type === 'dblclick' ? 2 : 1 });
  el.dispatchEvent(ev);
}

/**
 * @param {'down'|'move'|'up'|'tap'|'dblclick'} type
 * @returns {{ target: string }} what was under the point (tag + data-testid)
 */
function syntheticPointer(type, x, y) {
  const at = document.elementFromPoint(x, y) || document.body;
  switch (type) {
    case 'down':
      pressed = at;
      fire(at, 'pointerdown', x, y, 1);
      fire(at, 'mousedown', x, y, 1);
      break;
    case 'move':
      fire(at, 'pointermove', x, y, pressed ? 1 : 0);
      fire(at, 'mousemove', x, y, pressed ? 1 : 0);
      break;
    case 'up':
      fire(at, 'pointerup', x, y, 0);
      fire(at, 'mouseup', x, y, 0);
      // A click goes to the element both ends share, as a real one does.
      if (pressed && (pressed === at || pressed.contains(at) || at.contains(pressed))) {
        fire(pressed.contains(at) ? at : pressed, 'click', x, y, 0);
      }
      pressed = null;
      break;
    case 'tap':
      syntheticPointer('down', x, y);
      syntheticPointer('up', x, y);
      break;
    case 'dblclick':
      syntheticPointer('tap', x, y);
      syntheticPointer('tap', x, y);
      fire(at, 'dblclick', x, y, 0);
      break;
    default:
      throw new Error(`syntheticPointer: unknown type "${type}"`);
  }
  const testid = at.dataset && at.dataset.testid;
  return { target: `${String(at.tagName).toLowerCase()}${testid ? `[${testid}]` : ''}` };
}

module.exports = { syntheticPointer };
