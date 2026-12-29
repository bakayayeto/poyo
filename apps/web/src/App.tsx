import { useEffect, useState } from 'react';
import {
  isDriveConnected,
  silentRefreshGoogleDrive,
  wasDriveConnectedPreviously,
} from './cloud/googleDrive';
import { LandingGate } from './components/LandingGate';
import { WidgetView } from './components/WidgetView';
import { Workspace } from './components/Workspace';
import { addFriend, friendsPresence } from './p2p/friendsManager';
import { generateRoomCode, normalizeRoomCode } from './utils/format';
import { createRoomAsOwner } from './utils/roomGovernance';
import { loadSavedRooms, saveRoomTitle } from './utils/storage';

interface LaunchIntent {
  room: string | null;
  widget: boolean;
  sharedDraft: string;
}

function parseLaunchIntent(): LaunchIntent {
  const params = new URLSearchParams(window.location.search);
  const addFriendId = params.get('add_friend')?.trim();
  const addFriendName = params.get('friend_name')?.trim();

  if (addFriendId) {
    const added = addFriend(addFriendId, addFriendName);
    if (added) {
      saveRoomTitle(added.roomCode, added.name);
      return { room: added.roomCode, widget: false, sharedDraft: '' };
    }
  }

  const rawRoom = params.get('room');
  const normalizedRoom = rawRoom ? normalizeRoomCode(rawRoom) : '';
  const action = params.get('action');
  const widget = params.get('widget') === '1';

  const sharedParts = [
    params.get('shared_title')?.trim(),
    params.get('shared_text')?.trim(),
    params.get('shared_url')?.trim(),
  ].filter((v): v is string => Boolean(v));
  const sharedDraft = Array.from(new Set(sharedParts)).join('\n');

  const lastSaved = loadSavedRooms()[0]?.roomCode ?? null;

  if (normalizedRoom.length >= 2) {
    return { room: normalizedRoom, widget, sharedDraft };
  }

  if (widget) {
    return { room: lastSaved ?? generateRoomCode(), widget: true, sharedDraft };
  }

  if (action === 'last' || sharedDraft) {
    return { room: lastSaved ?? generateRoomCode(), widget: false, sharedDraft };
  }

  if (action === 'new') {
    const freshCode = generateRoomCode();
    createRoomAsOwner(freshCode);
    return { room: freshCode, widget: false, sharedDraft: '' };
  }

  return { room: null, widget: false, sharedDraft: '' };
}

function updateUrlRoom(roomCode: string | null): void {
  const url = new URL(window.location.href);
  url.searchParams.delete('widget');
  url.searchParams.delete('action');
  url.searchParams.delete('add_friend');
  url.searchParams.delete('friend_name');
  url.searchParams.delete('shared_title');
  url.searchParams.delete('shared_text');
  url.searchParams.delete('shared_url');
  if (roomCode) {
    url.searchParams.set('room', roomCode);
  } else {
    url.searchParams.delete('room');
  }
  window.history.replaceState(null, '', url.toString());
}

export default function App() {
  const [launch] = useState<LaunchIntent>(() => parseLaunchIntent());
  const [widgetMode, setWidgetMode] = useState<boolean>(launch.widget);
  const [activeRoom, setActiveRoom] = useState<string | null>(launch.room);
  const [initialCode, setInitialCode] = useState<string>(
    () => launch.room ?? generateRoomCode()
  );

  // Attempt silent Google Drive token renewal & start friends presence on launch
  useEffect(() => {
    friendsPresence.start();
    if (!isDriveConnected() && wasDriveConnectedPreviously()) {
      void silentRefreshGoogleDrive();
    }
  }, []);

  const handleEnterRoom = (roomCode: string, isCreator = false) => {
    const normalized = normalizeRoomCode(roomCode);
    if (normalized.length < 2) return;
    if (isCreator) {
      createRoomAsOwner(normalized);
    }
    setWidgetMode(false);
    updateUrlRoom(normalized);
    setActiveRoom(normalized);
  };

  const handleLeave = () => {
    setWidgetMode(false);
    updateUrlRoom(null);
    setActiveRoom(null);
    setInitialCode(generateRoomCode());
  };

  const handleSwitchRoom = (roomCode: string, title?: string) => {
    const normalized = normalizeRoomCode(roomCode);
    if (normalized.length < 2) return;
    if (title) saveRoomTitle(normalized, title);
    setWidgetMode(false);
    updateUrlRoom(normalized);
    setActiveRoom(normalized);
  };

  if (widgetMode && activeRoom) {
    return (
      <WidgetView
        initialRoomCode={activeRoom}
        onOpenFullApp={(code) => handleEnterRoom(code)}
      />
    );
  }

  if (activeRoom) {
    return (
      <Workspace
        key={activeRoom}
        roomCode={activeRoom}
        initialSharedText={launch.sharedDraft}
        onSwitchRoom={handleSwitchRoom}
        onLeave={handleLeave}
      />
    );
  }

  return (
    <LandingGate initialRoomCode={initialCode} onEnterRoom={handleEnterRoom} />
  );
}
