"""Orders build tasks so that each runs after the tasks it needs."""


def order(tasks):
    """`tasks` maps each task's name to the names of the tasks it needs."""
    done = []

    def visit(name):
        for dep in tasks[name]:
            visit(dep)
        if name not in done:
            done.append(name)

    for name in tasks:
        visit(name)
    return done
