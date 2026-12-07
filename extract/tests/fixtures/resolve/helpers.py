from typing import TYPE_CHECKING  # $ import=resolve-helpers-import-typing-type-checking


def double(x):
    return x * 2


class Shape:
    sides = 0


class Runner:
    def __call__(self, *args):
        return args


run = Runner()  # $ callee=resolve-helpers-callee-runner


def decorator_factory():
    return run


class Repo[T]:
    pass


if TYPE_CHECKING:
    Marker = int
else:

    class Marker:
        pass
