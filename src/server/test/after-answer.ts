type Task = () => Promise<void>;

// Kept outside this module, because some tests load the modules again.
const shared = globalThis as { tessaraTasks?: Task[] };

/** What the server wants to do after its answers. In a test nobody does it until `finishTasks`. */
export const tasks: Task[] = (shared.tessaraTasks ??= []);

/** Stands in for `after` of Next.js, which works only inside a request to Next.js. */
export function after(task: Task): void {
  tasks.push(task);
}

/** Does what Next.js does once an answer is sent. */
export async function finishTasks(): Promise<void> {
  for (const task of tasks.splice(0)) await task();
}
