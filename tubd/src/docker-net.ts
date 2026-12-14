// Joining a container to one more Docker network without moving its default route.
//
// Docker gives a container with several networks its default route from one of them (the highest
// gateway priority, then its own ordering, which follows network names). So joining tubd to a tub's
// network for a widget, or an owner's proxy to the edge network, could move that container's
// default route: its outgoing traffic would leave through the new network, and the connections it
// was answering on a published port reset, mid-request. Every join here is to reach something on
// that network, never for a way out, so each asks for the lowest priority (Docker 28 and later).
// An older Docker doesn't know the flag; then the join goes ahead as before.

export type DockerRun = (args: string[]) => Promise<string>;

/** Whether this Docker takes --gw-priority: unknown until the first join. */
let gwPriority: boolean | undefined;

export async function connectNetwork(docker: DockerRun, network: string, container: string, o: { alias?: string } = {}): Promise<void> {
  const head = ['network', 'connect', ...(o.alias ? ['--alias', o.alias] : [])];
  if (gwPriority !== false) {
    try {
      await docker([...head, '--gw-priority=-1', network, container]);
      gwPriority = true;
      return;
    } catch (e) {
      if (gwPriority === true || !OLD_DOCKER.test(e instanceof Error ? e.message : String(e))) throw e;
      gwPriority = false;
    }
  }
  await docker([...head, network, container]);
}

/** What a Docker before 28 says about the flag (the CLI, or the daemon's API version). */
const OLD_DOCKER = /gw-priority|unknown flag|API version|requires API|not supported/i;

/** For tests: forget what was learnt about this Docker. */
export function resetGwPriority(): void {
  gwPriority = undefined;
}
