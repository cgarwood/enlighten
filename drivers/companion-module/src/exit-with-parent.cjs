// Loaded into every module's process first. Module code doesn't notice that whoever started it is
// gone, and would go on controlling the equipment on its own.
process.on('disconnect', () => process.exit(0));
