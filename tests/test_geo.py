import pytest
from fastapi import HTTPException

from src.geo import BBox, parse_bbox


def test_parse_bbox_none():
    assert parse_bbox(None) is None
    assert parse_bbox("") is None


def test_parse_bbox_ok_and_clamped():
    assert parse_bbox("37.7,44.5,38.1,44.8") == BBox(37.7, 44.5, 38.1, 44.8)
    assert parse_bbox("-200,-95,200,95") == BBox(-180.0, -90.0, 180.0, 90.0)


@pytest.mark.parametrize("raw", ["1,2,3", "a,b,c,d", "10,0,5,1", "0,10,1,5"])
def test_parse_bbox_invalid(raw):
    with pytest.raises(HTTPException):
        parse_bbox(raw)
