'use strict';

// A deterministic journal primitive for host migration. Events are JSON values;
// reducers must be pure and must not read clocks, generate IDs, or emit packets.
// The transport is responsible for acknowledgements, leader election, and
// serializing binary protocol inputs before appending them.
function copy(value) {
	const json = JSON.stringify(value);
	if (json === undefined) throw new TypeError('Event must be JSON serializable');
	return JSON.parse(json);
}

function createJournal(reducer, initialState) {
	let state = copy(initialState);
	let sequence = 0;
	const events = [];
	function apply(entry) {
		if (!entry || !Number.isSafeInteger(entry.sequence) || entry.sequence !== sequence + 1) {
			throw new Error('Journal sequence gap or duplicate');
		}
		const safe = copy(entry);
		const next = reducer(copy(state), copy(safe.event));
		// Do not advance the sequence if reduction or serialization fails.
		state = copy(next);
		sequence = safe.sequence;
		events.push(safe);
		return copy(safe);
	}
	return {
		append(event) { return apply({ sequence: sequence + 1, event }); },
		apply,
		getState() { return copy(state); },
		getSequence() { return sequence; },
		eventsAfter(after) {
			if (!Number.isSafeInteger(after) || after < 0 || after > sequence) throw new RangeError('Invalid journal sequence');
			return copy(events.filter(entry => entry.sequence > after));
		}
	};
}
module.exports = { createJournal };
