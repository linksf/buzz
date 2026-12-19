import { createSlideToBuzz } from './slide-to-buzz.js';
import test from 'node:test';
import assert from 'node:assert/strict';
function setup() {
  let t = 0;
  const s = createSlideToBuzz({now: () => t});
  return {s, advance: ms => { t += ms; }};
}
test('taps and partial slides never activate', () => {
  const {s, advance} = setup();
  s.pointerDown(0, 100); advance(3000);
  assert.equal(s.pointerUp().fire, false);
  s.pointerDown(0, 100); s.pointerMove(50); advance(3000);
  assert.equal(s.pointerUp().fire, false);
});
test('only endpoint hold time becomes pulse duration, once on release', () => {
  const {s, advance} = setup();
  s.pointerDown(0, 100); advance(900); s.pointerMove(100);
  advance(735); assert.equal(s.chargeMs, 735);
  assert.deepEqual(s.pointerUp(), {progress: 0, fire: true, pulseMs: 735});
  assert.equal(s.pointerUp().fire, false);
  assert.equal(s.chargeMs, 0);
});
test('holding beyond two seconds caps at 2000 and never fires before release', () => {
  const {s, advance} = setup();
  s.pointerDown(0, 100); assert.equal(s.pointerMove(100).fire, false);
  advance(9000); assert.equal(s.chargeMs, 2000);
  assert.equal(s.pointerUp().pulseMs, 2000);
});
test('leaving endpoint clears charge; returning starts fresh', () => {
  const {s, advance} = setup();
  s.pointerDown(0, 100); s.pointerMove(100); advance(900);
  s.pointerMove(50); assert.equal(s.chargeMs, 0);
  advance(400); s.pointerMove(100); advance(250);
  assert.equal(s.pointerUp().pulseMs, 250);
});
test('cancellation, hiding, blur, and disabling discard charged gestures', () => {
  for (const disable of [false, true]) {
    const {s, advance} = setup();
    s.pointerDown(0, 100); s.pointerMove(100); advance(1500);
    if (disable) s.setDisabled(true); else s.cancel();
    advance(3000); s.setDisabled(false);
    assert.equal(s.pointerUp().fire, false);
    assert.equal(s.chargeMs, 0);
  }
});
test('zero hold time sends no command', () => {
  const {s} = setup(); s.pointerDown(0, 100); s.pointerMove(100);
  assert.equal(s.pointerUp().fire, false);
});
test('keyboard requires positioning then deliberate hold and release', () => {
  const {s, advance} = setup();
  s.keyDown('Enter'); advance(1000); assert.equal(s.keyUp('Enter').fire, false);
  s.keyDown('End'); advance(1000); assert.equal(s.chargeMs, 0);
  s.keyDown('Enter'); advance(800); s.keyDown('Enter'); advance(100);
  assert.equal(s.keyUp('Enter').pulseMs, 900);
  assert.equal(s.keyUp('Enter').fire, false);
});
test('keyboard charge cancels on escape', () => {
  const {s, advance} = setup(); s.keyDown('End'); s.keyDown(' '); advance(500);
  s.keyDown('Escape'); assert.equal(s.keyUp(' ').fire, false);
});

// Drive the actual page event handlers with Firebase and the DOM stubbed out.
import vm from 'node:vm';
import fs from 'node:fs';
test('page wiring cancels hidden/blur gestures and sends one measured request without retries', async () => {
  let time = 0;
  const requests = [];
  const events = () => {
    const handlers = new Map();
    return {
      addEventListener(name, fn) { handlers.set(name, [...(handlers.get(name) || []), fn]); },
      emit(name, event = {}) { for (const fn of handlers.get(name) || []) fn(event); },
    };
  };
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const captured = new Set();
      elements.set(id, {...events(), textContent: '', style: {setProperty() {}},
        classList: {toggle() {}, add() {}, remove() {}}, setAttribute() {},
        clientWidth: 260, getBoundingClientRect: () => ({left: 0, width: 260}),
        setPointerCapture: id => captured.add(id), hasPointerCapture: id => captured.has(id),
        releasePointerCapture: id => captured.delete(id),
      });
    }
    return elements.get(id);
  }
  const document = {...events(), visibilityState: 'visible',
    getElementById: element, querySelectorAll: () => []};
  const window = events();
  const source = fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8')
    .replace(/import\s+[\s\S]*?\s+from\s+"[^"]+";/g, '');
  const context = vm.createContext({document, window, console, Date,
    performance: {now: () => time}, requestAnimationFrame() {}, setInterval() {},
    createSlideToBuzz: () => createSlideToBuzz({now: () => time}),
    initializeApp: () => ({}), firebaseConfig: {}, getAuth: () => ({}),
    getDatabase: () => ({}), getFunctions: () => ({}), ref: () => ({}),
    GoogleAuthProvider: class {}, onAuthStateChanged() {},
    httpsCallable: (_, name) => async data => {
      if (name === 'triggerBuzz') { requests.push(data); throw new Error('Network failure'); }
    },
  });
  vm.runInContext(source, context);
  const control = element('slide-to-buzz');
  const pointer = x => ({clientX: x, pointerId: 1, isPrimary: true, button: 0, preventDefault() {}});
  const begin = () => { control.emit('pointerdown', pointer(25)); control.emit('pointermove', pointer(225)); time += 800; };
  control.emit('pointerdown', pointer(25)); control.emit('pointerup', pointer(25));
  assert.equal(requests.length, 0);
  begin(); control.emit('pointercancel'); control.emit('pointerup', pointer(225));
  begin(); window.emit('blur'); control.emit('pointerup', pointer(225));
  begin(); document.visibilityState = 'hidden'; document.emit('visibilitychange');
  document.visibilityState = 'visible'; document.emit('visibilitychange'); control.emit('pointerup', pointer(225));
  assert.equal(requests.length, 0);
  begin(); control.emit('pointerup', pointer(225)); control.emit('pointerup', pointer(225));
  await Promise.resolve(); await Promise.resolve();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].pulseMs, 800);
  window.emit('online'); document.emit('visibilitychange');
  await Promise.resolve();
  assert.equal(requests.length, 1);
  const press = (key, repeat = false) => control.emit('keydown', {key, repeat, preventDefault() {}});
  press('ArrowRight');
  for (let i = 0; i < 8; i++) press('ArrowRight', true);
  time += 1000;
  assert.equal(requests.length, 1);
  press(' ');
  time += 650;
  press(' ', true);
  assert.equal(requests.length, 1);
  control.emit('keyup', {key: ' '});
  assert.equal(requests.length, 2);
  assert.equal(requests[1].pulseMs, 650);
});
