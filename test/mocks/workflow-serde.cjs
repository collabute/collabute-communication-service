// Jest shim for @workflow/serde (ESM-only). Symbol.for keys the global
// registry, so these are identical to the real package's exports.
exports.WORKFLOW_SERIALIZE = Symbol.for('workflow-serialize');
exports.WORKFLOW_DESERIALIZE = Symbol.for('workflow-deserialize');
