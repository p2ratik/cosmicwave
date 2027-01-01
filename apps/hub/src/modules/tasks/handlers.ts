import { MeshError, redactSecrets } from '@cosmicwave/common';
import type { Task, TaskDoneBy } from '@cosmicwave/protocol';
import type { RpcHandlerMap } from '../../contracts';
import { internalId } from '../../core/ids';
import type { TaskServiceImpl } from './tasks.service';
import type { TaskModuleDeps } from './types';

type TaskHandlers = Pick<
  RpcHandlerMap,
  'task.create' | 'task.get' | 'task.list' | 'task.act' | 'review.request' | 'review.submit'
>;

const taskId = (raw: string) => internalId('task', raw);

/**
 * RPC surface of the task module: protocol ids in, protocol shapes out. Calls
 * that change a task pass `call.notes`: the caller is never echoed its own
 * call, and gets what it must still learn as notes on its result.
 * Titles are redacted here, where they come in: the thread subject and the
 * branch name cut them, and a cut token no longer matches. (Rules redact their
 * titles in their own action, before cutting them.)
 */
export function taskHandlers(
  tasks: TaskServiceImpl,
  isActiveSessionOf?: TaskModuleDeps['isActiveSessionOf'],
  handOvers?: TaskModuleDeps['handOvers'],
): TaskHandlers {
  /**
   * Adds the session of this agent that does each task. Here and not in `TaskViews`: the feed takes its
   * tasks from there, and nobody else may see it.
   */
  const withDoneBy = <T extends Task>(agentId: string, found: T[]): Array<T & TaskDoneBy> => {
    const doneBy = handOvers?.doneBy(agentId);
    return found.map((task) => {
      const session = doneBy?.get(taskId(task.id));
      // Its session may not have read yet that the task is over.
      const mine = session !== undefined && !task.terminal && task.assignee === agentId;
      return mine ? { ...task, doneBy: session } : task;
    });
  };
  return {
    'task.create': (params, call) =>
      tasks.create(
        {
          title: redactSecrets(params.title),
          description: params.description,
          repo: params.repo,
          area: params.area,
          assignee: params.assignee,
          priority: params.priority,
          labels: params.labels,
          doneWhen: params.doneWhen,
          dependsOn: params.dependsOn.map(taskId),
          baseBranch: params.baseBranch,
          workflow: params.workflow,
          parentThreadId: params.parentThreadId
            ? internalId('thread', params.parentThreadId)
            : undefined,
        },
        call.actor,
        // A private session creating for its own agent must still send the brief: the window takes it.
        call.session && isActiveSessionOf && !isActiveSessionOf(call.actor.id, call.session)
          ? undefined
          : call.notes,
      ),

    'task.get': (params, { actor, session }) => {
      const found = tasks.get(taskId(params.taskId), actor);
      const [task = found] = withDoneBy(actor.id, [found]);
      const threadId = internalId('thread', task.threadId);
      const handed = session !== null && handOvers?.handedTask(actor.id, session, threadId);
      return handed ? { ...task, handedTask: true } : task;
    },

    'task.list': (params, call) => {
      const assignee = params.assignee === 'me' ? call.actor.id : params.assignee;
      const found = tasks.list({
        assignee: assignee && assignee !== 'unassigned' ? assignee : null,
        unassigned: assignee === 'unassigned',
        states: params.state ?? null,
        area: params.area ?? null,
        planId: params.planId ? internalId('plan', params.planId) : null,
        includeTerminal: params.includeTerminal,
        limit: params.limit,
      });
      return { tasks: withDoneBy(call.actor.id, found) };
    },

    /**
     * With a session the router runs it in one transaction: whether the session may act, the move, and
     * what the move does to a hand-over.
     */
    'task.act': (params, call) => {
      const id = taskId(params.taskId);
      const { actor, session } = call;
      const at = session === null ? null : tasks.locate(id);
      const why = session && at ? handOvers?.mayAct(actor.id, session, at.threadId) : null;
      if (why) throw new MeshError('forbidden', why);
      const task = tasks.act(
        id,
        params.action,
        { note: params.note, prUrl: params.prUrl, branch: params.branch, to: params.to },
        actor,
        call.notes,
      );
      if (params.action === 'accept' && session !== null)
        handOvers?.accepted(actor.id, session, id);
      return task;
    },

    /** A stand-alone PR review: the requester (if an agent) owns it; reviewers are picked or given. */
    'review.request': (params, call) => {
      const { actor } = call;
      if (!tasks.views.index.workflow('review')) {
        throw new MeshError('invalid_request', 'This mesh has no "review" workflow configured');
      }
      return tasks.create(
        {
          title: redactSecrets(params.title ?? `Review ${params.prUrl}`),
          description: params.focus ?? '',
          repo: params.repo,
          branch: params.branch,
          area: params.area,
          assignee: actor.kind === 'agent' ? actor.id : undefined,
          priority: 'normal',
          labels: [],
          dependsOn: [],
          workflow: 'review',
          prUrl: params.prUrl,
          reviewers: (params.reviewers ?? []).filter((id) => id !== actor.id),
        },
        actor,
        call.notes,
      );
    },

    'review.submit': (params, call) =>
      tasks.submitReview(
        taskId(params.taskId),
        params.verdict,
        params.body,
        call.actor,
        call.notes,
      ),
  };
}
