const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function encodeRemainingLength(length: number): number[] {
  const bytes: number[] = [];
  let value = length;
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value > 0) {
      byte |= 0x80;
    }
    bytes.push(byte);
  } while (value > 0);
  return bytes;
}

function encodeUtf8(str: string): Uint8Array {
  const utf8 = encoder.encode(str);
  const out = new Uint8Array(2 + utf8.length);
  out[0] = (utf8.length >> 8) & 0xff;
  out[1] = utf8.length & 0xff;
  out.set(utf8, 2);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, part) => acc + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function buildPacket(headerByte: number, body: Uint8Array): Uint8Array {
  const rem = encodeRemainingLength(body.length);
  const out = new Uint8Array(1 + rem.length + body.length);
  out[0] = headerByte;
  out.set(rem, 1);
  out.set(body, 1 + rem.length);
  return out;
}

function buildConnectPacket(clientId: string): Uint8Array {
  const protocolName = encodeUtf8('MQTT');
  const flags = new Uint8Array([
    0x04, // MQTT 3.1.1
    0x02, // Clean Session
    0x00,
    0x3c, // Keep Alive = 60s
  ]);
  const payload = encodeUtf8(clientId);
  return buildPacket(0x10, concatBytes([protocolName, flags, payload]));
}

function buildSubscribePacket(packetId: number, topic: string): Uint8Array {
  const pid = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeUtf8(topic);
  const qos = new Uint8Array([0x00]);
  return buildPacket(0x82, concatBytes([pid, topicBytes, qos]));
}

function buildPublishPacket(topic: string, message: string): Uint8Array {
  const topicBytes = encodeUtf8(topic);
  const payload = encoder.encode(message);
  return buildPacket(0x30, concatBytes([topicBytes, payload]));
}

const PINGREQ_PACKET = new Uint8Array([0xc0, 0x00]);
const DISCONNECT_PACKET = new Uint8Array([0xe0, 0x00]);

export interface MqttRelayCallbacks {
  onReady: () => void;
  onMessage: (payload: string) => void;
  onDisconnect: () => void;
}

export class MqttRelay {
  private readonly topic: string;
  private readonly clientId: string;
  private readonly callbacks: MqttRelayCallbacks;

  private ws: WebSocket | null = null;
  private brokerIndex = 0;
  private ready = false;
  private destroyed = false;
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private connectTimeout: number | null = null;

  constructor(topic: string, callbacks: MqttRelayCallbacks) {
    this.topic = topic;
    this.clientId = `poyo-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
    this.callbacks = callbacks;
  }

  get isReady(): boolean {
    return this.ready && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect(): void {
    this.destroyed = false;
    this.openSocket();
  }

  ensureConnected(): void {
    if (this.destroyed) return;
    if (
      !this.ws ||
      this.ws.readyState === WebSocket.CLOSED ||
      this.ws.readyState === WebSocket.CLOSING
    ) {
      this.openSocket();
    }
  }

  publish(payload: string): boolean {
    if (!this.isReady || !this.ws) return false;
    try {
      this.ws.send(buildPublishPacket(this.topic, payload));
      return true;
    } catch {
      return false;
    }
  }

  disconnect(): void {
    this.destroyed = true;
    this.ready = false;
    this.clearTimers();

    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(DISCONNECT_PACKET);
        }
        socket.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  private clearTimers(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.connectTimeout !== null) {
      window.clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
  }

  private openSocket(): void {
    if (this.destroyed) return;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.ready = false;
    this.clearTimers();

    const url = BROKERS[this.brokerIndex % BROKERS.length];

    try {
      const ws = new WebSocket(url, 'mqtt');
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      this.connectTimeout = window.setTimeout(() => {
        if (!this.ready && this.ws === ws) {
          ws.close();
        }
      }, 4500);

      ws.onopen = () => {
        if (this.destroyed || this.ws !== ws) {
          ws.close();
          return;
        }
        ws.send(buildConnectPacket(this.clientId));
      };

      ws.onmessage = (event) => {
        if (this.destroyed || this.ws !== ws) return;
        if (event.data instanceof ArrayBuffer) {
          this.handleBinaryFrame(new Uint8Array(event.data));
        } else if (event.data instanceof Blob) {
          void event.data.arrayBuffer().then((buf) => {
            if (!this.destroyed && this.ws === ws) {
              this.handleBinaryFrame(new Uint8Array(buf));
            }
          });
        }
      };

      ws.onerror = () => {
        // onclose handles failover and reconnect
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        const wasReady = this.ready;
        this.ready = false;
        this.clearTimers();

        if (wasReady) {
          this.callbacks.onDisconnect();
        }

        if (!this.destroyed) {
          this.brokerIndex = (this.brokerIndex + 1) % BROKERS.length;
          this.reconnectTimer = window.setTimeout(() => {
            this.openSocket();
          }, 1500);
        }
      };
    } catch {
      this.brokerIndex = (this.brokerIndex + 1) % BROKERS.length;
      this.reconnectTimer = window.setTimeout(() => {
        this.openSocket();
      }, 2000);
    }
  }

  private handleBinaryFrame(bytes: Uint8Array): void {
    let offset = 0;

    while (offset < bytes.length) {
      const headerByte = bytes[offset++];
      const packetType = (headerByte >> 4) & 0x0f;

      let multiplier = 1;
      let remainingLength = 0;
      let encodedByte = 0;
      do {
        if (offset >= bytes.length) return;
        encodedByte = bytes[offset++];
        remainingLength += (encodedByte & 0x7f) * multiplier;
        multiplier *= 128;
      } while ((encodedByte & 0x80) !== 0);

      if (offset + remainingLength > bytes.length) return;
      const bodyStart = offset;
      const bodyEnd = offset + remainingLength;
      offset = bodyEnd;

      if (packetType === 2) {
        // CONNACK
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(buildSubscribePacket(1, this.topic));
        }
      } else if (packetType === 9) {
        // SUBACK
        if (this.connectTimeout !== null) {
          window.clearTimeout(this.connectTimeout);
          this.connectTimeout = null;
        }
        this.ready = true;
        this.pingTimer = window.setInterval(() => {
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(PINGREQ_PACKET);
          }
        }, 25_000);
        this.callbacks.onReady();
      } else if (packetType === 3) {
        // PUBLISH
        if (bodyEnd - bodyStart < 2) continue;
        const topicLen = (bytes[bodyStart] << 8) | bytes[bodyStart + 1];
        let payloadStart = bodyStart + 2 + topicLen;
        const qos = (headerByte >> 1) & 0x03;
        if (qos > 0) {
          payloadStart += 2;
        }
        if (payloadStart <= bodyEnd) {
          const text = decoder.decode(bytes.subarray(payloadStart, bodyEnd));
          this.callbacks.onMessage(text);
        }
      }
    }
  }
}
