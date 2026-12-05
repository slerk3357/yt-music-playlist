from ytpl.views import Views, round3


def test_round3():
    assert round3(999) == 999
    assert round3(1234567) == 1230000
    assert round3(98765) == 98800


def test_stale_and_save(tmp_path):
    v = Views(tmp_path / "views.yaml")
    v.set("a", 1234, "2026-12-01")
    v.set("b", 5, "2026-11-20")
    # 記録がない曲を先に、古い順。7日たっていない曲は読み直さない
    assert v.stale(["a", "b", "c"], "2026-12-04") == ["c", "b"]
    assert v.stale(["a"], "2026-12-08") == ["a"]
    v.save()
    w = Views(tmp_path / "views.yaml")
    assert w.get("a") == 1230 and w.get("c") is None
