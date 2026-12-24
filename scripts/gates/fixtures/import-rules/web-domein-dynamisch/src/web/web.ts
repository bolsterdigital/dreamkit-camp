export const taken = async () => (await import('../domein/tasks.ts')).listTasks;
