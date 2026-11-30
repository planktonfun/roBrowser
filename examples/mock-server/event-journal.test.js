'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createJournal } = require('./event-journal');

function reducer(state, event) {
	if (event.type === 'damage') state.hp -= event.amount;
	else if (event.type === 'pickup') state.items.push(event.item);
	else throw new Error('Unknown event');
	return state;
}
test('ordered events replay into the same state on another peer', () => {
	const leader = createJournal(reducer, { hp: 100, items: [] });
	const backup = createJournal(reducer, { hp: 100, items: [] });
	leader.append({ type: 'damage', amount: 15 });
	leader.append({ type: 'pickup', item: 501 });
	for (const event of leader.eventsAfter(0)) backup.apply(event);
	assert.deepEqual(backup.getState(), leader.getState());
	assert.equal(backup.getSequence(), 2);
	backup.append({ type: 'damage', amount: 10 });
	assert.deepEqual(backup.getState(), { hp: 75, items: [501] });
});
test('reject gaps, duplicates and failed reducers without changing state', () => {
	const journal = createJournal(reducer, { hp: 100, items: [] });
	assert.throws(() => journal.apply({ sequence: 2, event: { type: 'damage', amount: 2 } }), /sequence/);
	journal.append({ type: 'damage', amount: 4 });
	assert.throws(() => journal.apply({ sequence: 1, event: { type: 'damage', amount: 2 } }), /sequence/);
	assert.throws(() => journal.append({ type: 'invalid' }), /Unknown/);
	assert.equal(journal.getSequence(), 1);
	assert.equal(journal.getState().hp, 96);
});
test('callers cannot mutate journal entries or state by reference', () => {
	const journal = createJournal(reducer, { hp: 100, items: [] });
	const event = { type: 'pickup', item: { id: 501 } };
	const entry = journal.append(event);
	event.item.id = 1; entry.event.item.id = 2;
	journal.getState().items[0].id = 3;
	journal.eventsAfter(0)[0].event.item.id = 4;
	assert.equal(journal.getState().items[0].id, 501);
	assert.equal(journal.eventsAfter(0)[0].event.item.id, 501);
});
