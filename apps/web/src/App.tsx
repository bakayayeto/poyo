import { useEffect, useState } from 'react';
import {
  isDriveConnected,
  silentRefreshGoogleDrive,
  wasDriveConnectedPreviously,
} from './cloud/googleDrive';
import { LandingGate } from './components/LandingGate';
import { Workspace } from './components/Workspace';
import { generateRoomCode, normalizeRoomCode } from './utils/format';

function getRoomFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('room');
  if (!raw) return null;
  const normalized = normalizeRoomCode(raw);
  return normalized.length >= 2 ? normalized : null;
}

function updateUrlRoom(roomCode: string | null): void {
  const url = new URL(window.location.href);
  if (roomCode) {
    url.searchParams.set('room', roomCode);
  } else {
    url.searchParams.delete('room');
  }
  window.history.replaceState(null, '', url.toString());
}

export default function App() {
  const urlRoom = getRoomFromUrl();
  const [activeRoom, setActiveRoom] = useState<string | null>(urlRoom);
  const [initialCode, setInitialCode] = useState<string>(
    () => urlRoom ?? generateRoomCode()
  );

  // Attempt silent Google Drive token renewal on launch if previously connected
  useEffect(() => {
    if (!isDriveConnected() && wasDriveConnectedPreviously()) {
      void silentRefreshGoogleDrive();
    }
  }, []);

  const handleEnterRoom = (roomCode: string) => {
    const normalized = normalizeRoomCode(roomCode);
    if (normalized.length < 2) return;
    updateUrlRoom(normalized);
    setActiveRoom(normalized);
  };

  const handleLeave = () => {
    updateUrlRoom(null);
    setActiveRoom(null);
    setInitialCode(generateRoomCode());
  };

  if (activeRoom) {
    return <Workspace roomCode={activeRoom} onLeave={handleLeave} />;
  }

  return (
    <LandingGate initialRoomCode={initialCode} onEnterRoom={handleEnterRoom} />
  );
}
