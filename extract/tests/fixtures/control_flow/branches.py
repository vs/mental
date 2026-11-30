def branches(a, b, items, value):
    if a and (b or not a):
        pass
    elif a > 1:
        return 1
    x = 1 if a else 2
    assert b
    for item in items:
        if item:
            continue
        break
    else:
        pass
    while a:
        a = a - 1
    ys = {y for y in items if y}
    try:
        pass
    except:
        return 2
    finally:
        pass
    match value:
        case 1 | 2 if b:
            return ys
        case _:
            pass
    return x
