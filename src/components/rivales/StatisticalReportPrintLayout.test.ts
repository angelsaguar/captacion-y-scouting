import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { executeStatisticalReportPrint } from './StatisticalReportPrintLayout';

function createMockEventWindow(behavior: 'normal' | 'blocked' | 'throws') {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  let printCallCount = 0;
  let focusCallCount = 0;

  const dispatch = (type: string) => {
    const set = listeners.get(type);
    if (!set) return;
    for (const fn of set) {
      if (typeof fn === 'function') fn(new Event(type));
    }
  };

  return {
    get printCallCount() {
      return printCallCount;
    },
    get focusCallCount() {
      return focusCallCount;
    },
    dispatch,
    win: {
      addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        const set = listeners.get(type) || new Set();
        set.add(listener);
        listeners.set(type, set);
      },
      removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
        listeners.get(type)?.delete(listener);
      },
      focus() {
        focusCallCount += 1;
      },
      print() {
        printCallCount += 1;
        if (behavior === 'throws') {
          throw new Error('Print blocked');
        }
        if (behavior === 'normal') {
          dispatch('beforeprint');
        }
      },
    },
  };
}

function createMockDoc() {
  const attrs = new Map<string, string>();
  return {
    attrs,
    doc: {
      body: {
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        removeAttribute(k: string) {
          attrs.delete(k);
        },
      } as unknown as HTMLElement,
    },
  };
}

test('executeStatisticalReportPrint invokes print synchronously, activates print mode first, and restores on afterprint', () => {
  const mockWin = createMockEventWindow('normal');
  const mockDoc = createMockDoc();
  const events: string[] = [];

  const result = executeStatisticalReportPrint({
    targetWindow: mockWin.win,
    targetDocument: mockDoc.doc,
    enterPrintMode: () => events.push('enter'),
    exitPrintMode: () => events.push('exit'),
    onBlocked: () => events.push('blocked'),
    blockedDetectMs: 50,
  });

  assert.equal(result.invokedSynchronously, true);
  assert.equal(result.beforePrintFired, true);
  assert.equal(result.threwError, false);
  assert.equal(mockWin.focusCallCount, 1);
  assert.equal(mockWin.printCallCount, 1);
  assert.deepEqual(events, ['enter']);
  assert.equal(mockDoc.attrs.get('data-stat-report-printing'), 'true');

  // Simulate closing/canceling browser print preview
  mockWin.dispatch('afterprint');
  assert.deepEqual(events, ['enter', 'exit']);
  assert.equal(mockDoc.attrs.has('data-stat-report-printing'), false);
});

test('executeStatisticalReportPrint detects silent iframe sandbox block (no beforeprint), restores UI, and notifies onBlocked', async () => {
  const mockWin = createMockEventWindow('blocked');
  const mockDoc = createMockDoc();
  const events: string[] = [];

  const result = executeStatisticalReportPrint({
    targetWindow: mockWin.win,
    targetDocument: mockDoc.doc,
    enterPrintMode: () => events.push('enter'),
    exitPrintMode: () => events.push('exit'),
    onBlocked: () => events.push('blocked'),
    blockedDetectMs: 20,
  });

  assert.equal(result.invokedSynchronously, true);
  assert.equal(result.beforePrintFired, false);
  assert.equal(mockWin.printCallCount, 1);

  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(events, ['enter', 'exit', 'blocked']);
  assert.equal(mockDoc.attrs.has('data-stat-report-printing'), false);
});
