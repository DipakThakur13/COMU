"""Orders build tasks so that each runs after the tasks it needs."""
import heapq


class UnknownTaskError(ValueError):
    def __init__(self, task, needed_by):
        super().__init__(f"unknown task '{task}' needed by '{needed_by}'")
        self.task = task
        self.needed_by = needed_by


class CycleError(ValueError):
    def __init__(self, cycle):
        super().__init__(" -> ".join(cycle))
        self.cycle = cycle


def order(tasks):
    """`tasks` maps each task's name to the names of the tasks it needs."""
    for name in sorted(tasks):
        for dep in tasks[name]:
            if dep not in tasks:
                raise UnknownTaskError(dep, name)
    waiting = {name: set(deps) for name, deps in tasks.items()}
    needed_by = {name: [] for name in tasks}
    for name, deps in waiting.items():
        for dep in deps:
            needed_by[dep].append(name)
    ready = [name for name, deps in waiting.items() if not deps]
    heapq.heapify(ready)
    result = []
    while ready:
        name = heapq.heappop(ready)
        result.append(name)
        for other in needed_by[name]:
            waiting[other].discard(name)
            if not waiting[other]:
                heapq.heappush(ready, other)
    if len(result) < len(tasks):
        raise CycleError(_cycle(tasks, set(tasks) - set(result)))
    return result


def _cycle(tasks, left):
    name = min(left)
    path, seen = [], {}
    while name not in seen:
        seen[name] = len(path)
        path.append(name)
        name = min(dep for dep in tasks[name] if dep in left)
    cycle = path[seen[name]:]
    start = cycle.index(min(cycle))
    cycle = cycle[start:] + cycle[:start]
    return cycle + [cycle[0]]
