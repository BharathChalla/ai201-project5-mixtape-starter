"""
tests/test_notifications.py — Mixtape

Tests for notification creation logic.
"""

import pytest
from app import create_app, db
from models import User, Song
from services.notification_service import rate_song, get_notifications


@pytest.fixture
def app():
    app = create_app({"TESTING": True, "SQLALCHEMY_DATABASE_URI": "sqlite:///:memory:"})
    with app.app_context():
        db.create_all()
        yield app
        db.drop_all()


@pytest.fixture
def sharer_and_song(app):
    """Create a song sharer and a song, plus a second user to rate it."""
    with app.app_context():
        sharer = User(username="sharer", email="sharer@example.com")
        rater = User(username="rater", email="rater@example.com")
        db.session.add_all([sharer, rater])
        db.session.flush()

        song = Song(title="Test Song", artist="Test Artist", shared_by=sharer.id)
        db.session.add(song)
        db.session.commit()

        yield {"sharer": sharer, "rater": rater, "song": song}


def test_rating_a_song_notifies_the_sharer(app, sharer_and_song):
    """
    Rating a song should notify the user who originally shared it,
    the same way adding it to a playlist does.
    """
    with app.app_context():
        sharer_id = sharer_and_song["sharer"].id
        rater_id = sharer_and_song["rater"].id
        song_id = sharer_and_song["song"].id

        rate_song(rater_id, song_id, 5)

        notifications = get_notifications(sharer_id)
        assert len(notifications) == 1
        assert notifications[0]["type"] == "song_rated"


def test_rating_your_own_song_does_not_notify_you(app, sharer_and_song):
    """A user rating their own shared song should not generate a notification."""
    with app.app_context():
        sharer_id = sharer_and_song["sharer"].id
        song_id = sharer_and_song["song"].id

        rate_song(sharer_id, song_id, 4)

        notifications = get_notifications(sharer_id)
        assert notifications == []
