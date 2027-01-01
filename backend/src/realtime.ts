import http from 'http';
import cookieParser from 'cookie-parser';
import { Server as SocketIOServer } from 'socket.io';
import { verifyToken } from './middleware/auth';

let io: SocketIOServer | undefined;

/** Liga o Socket.IO. A identidade vem do cookie de login, nunca do que o cliente informa. */
export function setupRealtime(server: http.Server, frontendUrl: string): void {
  io = new SocketIOServer(server, {
    cors: { origin: frontendUrl, methods: ['GET', 'POST'], credentials: true },
  });

  io.engine.use(cookieParser());

  io.use((socket, next) => {
    try {
      const { cookies } = socket.request as http.IncomingMessage & { cookies?: Record<string, string> };
      socket.data.userId = verifyToken(cookies?.token ?? '').userId;
      next();
    } catch {
      next(new Error('Não autenticado'));
    }
  });

  // Uma sala por usuário: todas as abas abertas recebem os eventos.
  io.on('connection', (socket) => {
    socket.join(salaDoUsuario(socket.data.userId));
  });
}

export function emitUpdate(userId: string, event: string, data: any): void {
  io?.to(salaDoUsuario(userId)).emit(event, data);
}

const salaDoUsuario = (userId: string) => `user:${userId}`;
