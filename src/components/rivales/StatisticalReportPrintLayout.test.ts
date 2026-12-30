import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  executeStatisticalReportPrint,
  STATISTICAL_REPORT_HEADER_LINES,
  STATISTICAL_REPORT_PRINT_TITLE,
} from './StatisticalReportPrintLayout';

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

function createMockDoc(initialTitle = 'Gestión global de equipo - Captación y Scouting') {
  const attrs = new Map<string, string>();
  const docObj = {
    title: initialTitle,
    body: {
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      removeAttribute(k: string) {
        attrs.delete(k);
      },
    } as unknown as HTMLElement,
  };
  return {
    attrs,
    doc: docObj,
  };
}

test('executeStatisticalReportPrint invokes print synchronously, updates document.title for Chrome print, and restores on afterprint', () => {
  const mockWin = createMockEventWindow('normal');
  const mockDoc = createMockDoc('Gestión global de equipo - Captación y Scouting');
  const events: string[] = [];
  let titleDuringPrint = '';

  const wrappedWin = {
    ...mockWin.win,
    print() {
      titleDuringPrint = mockDoc.doc.title;
      mockWin.win.print();
    },
  };

  const result = executeStatisticalReportPrint({
    targetWindow: wrappedWin,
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
  assert.equal(titleDuringPrint, STATISTICAL_REPORT_PRINT_TITLE);
  assert.equal(titleDuringPrint.includes('FUNDACION'), false);
  assert.equal(titleDuringPrint.includes('AFE'), false);
  for (const line of STATISTICAL_REPORT_HEADER_LINES) {
    assert.equal(titleDuringPrint.includes(line), true);
  }

  // Simulate closing/canceling browser print preview
  mockWin.dispatch('afterprint');
  assert.deepEqual(events, ['enter', 'exit']);
  assert.equal(mockDoc.attrs.has('data-stat-report-printing'), false);
  assert.equal(mockDoc.doc.title, 'Gestión global de equipo - Captación y Scouting');
});

test('executeStatisticalReportPrint detects silent iframe sandbox block (no beforeprint), restores UI & title, and notifies onBlocked', async () => {
  const mockWin = createMockEventWindow('blocked');
  const mockDoc = createMockDoc('Gestión global de equipo - Captación y Scouting');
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
  assert.equal(mockDoc.doc.title, 'Gestión global de equipo - Captación y Scouting');
});
