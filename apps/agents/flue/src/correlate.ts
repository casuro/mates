// Which agent instance a Flue event belongs to. Events of a delivered
// conversation carry its instanceId; events inside a delegated task often do
// not, so they are traced back through ids learned from events that did.
//
// Only unique ids correlate: conversation, submission, turn and task ids.
// Session names never do: every agent in the process has a "default"
// session, and a task's parentSession is that name, so keying on names sent
// one chat's sub-agent activity (and model spend) to another.

export interface CorrelatedEvent {
  type: string;
  instanceId?: string;
  conversationId?: string;
  submissionId?: string;
  turnId?: string;
  taskId?: string;
}

export function createCorrelator() {
  const instanceByKey = new Map<string, string>();
  const keys = (e: CorrelatedEvent) => [e.taskId, e.submissionId, e.turnId, e.conversationId];

  /** The instance an event belongs to, or null while nothing links it to one. */
  function resolveInstance(e: CorrelatedEvent): string | null {
    let instance = e.instanceId ?? null;
    if (!instance) {
      for (const key of keys(e)) {
        if (key && instanceByKey.has(key)) {
          instance = instanceByKey.get(key)!;
          break;
        }
      }
    }
    if (!instance) return null;
    // Learn what this event carries. A task_start's taskId and conversationId
    // are the child's, so everything inside the task resolves from here on.
    for (const key of keys(e)) if (key) instanceByKey.set(key, instance);
    return instance;
  }

  return { resolveInstance };
}
