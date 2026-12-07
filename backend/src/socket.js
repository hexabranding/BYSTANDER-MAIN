import { Server } from 'socket.io';
import mongoose from 'mongoose';
import { verifyToken } from './utils/auth.js';
import { User, Booking } from './models/index.js';

let io = null;

/**
 * Checks whether an authenticated socket user is strictly the customer
 * or the assigned caregiver for the given booking.
 */
export const canAccessBookingRoom = async (user, bookingId) => {
  if (!user?._id || !bookingId || !mongoose.Types.ObjectId.isValid(String(bookingId))) {
    return false;
  }

  const booking = await Booking.findById(bookingId).select('customer caregiverUser').lean();
  if (!booking) {
    return false;
  }

  const userId = String(user._id);
  const isCustomer = Boolean(booking.customer && String(booking.customer) === userId);
  const isCaregiver = Boolean(booking.caregiverUser && String(booking.caregiverUser) === userId);
  return isCustomer || isCaregiver;
};

/**
 * Initializes the Socket.IO server on top of the Node HTTP server.
 * Provides real-time messaging, room-scoped delivery for bookings,
 * and user-scoped unread message alerts.
 *
 * @param {import('http').Server} httpServer
 * @param {string} [clientUrl='http://localhost:5173']
 * @returns {Server}
 */
export const initSocket = (httpServer, clientUrl = 'http://localhost:5173') => {
  io = new Server(httpServer, {
    cors: {
      origin: clientUrl,
      credentials: true,
      methods: ['GET', 'POST'],
    },
    pingTimeout: 60000,
    pingInterval: 25000,
  });

  // Authentication middleware: inspect auth token or cookie
  io.use(async (socket, next) => {
    try {
      let token = socket.handshake.auth?.token;

      if (!token && socket.handshake.headers?.authorization?.startsWith('Bearer ')) {
        token = socket.handshake.headers.authorization.split(' ')[1];
      }

      if (!token && socket.handshake.headers?.cookie) {
        const cookies = socket.handshake.headers.cookie.split(';').reduce((acc, c) => {
          const [k, v] = c.trim().split('=');
          if (k && v) acc[k] = decodeURIComponent(v);
          return acc;
        }, {});
        token = cookies.token;
      }

      if (token) {
        try {
          const decoded = verifyToken(token);
          const user = await User.findById(decoded.id).select('_id fullName name role email status');
          if (user && user.status !== 'blocked') {
            socket.user = user;
          }
        } catch {
          // Token invalid or expired - socket still connects as unauthenticated guest
        }
      }

      next();
    } catch (err) {
      next(err);
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.user?._id?.toString();
    if (userId) {
      socket.join(`user:${userId}`);
    }
    if (socket.user?.role) {
      socket.join(`role:${socket.user.role}`);
    }

    // Join booking conversation room (strictly restricted to that booking's customer & caregiver)
    socket.on('join_booking', async ({ bookingId } = {}, ack) => {
      try {
        const allowed = await canAccessBookingRoom(socket.user, bookingId);
        if (!allowed) {
          socket.emit('booking_join_error', {
            bookingId: bookingId || null,
            message: 'Forbidden: Only the booking customer and assigned caregiver may join this chat room.',
          });
          if (typeof ack === 'function') {
            ack({ ok: false, error: 'Forbidden' });
          }
          return;
        }
        socket.join(`booking:${bookingId}`);
        if (typeof ack === 'function') {
          ack({ ok: true });
        }
      } catch (err) {
        if (typeof ack === 'function') {
          ack({ ok: false, error: 'Unable to join booking room' });
        }
      }
    });

    // Leave booking conversation room
    socket.on('leave_booking', ({ bookingId } = {}) => {
      if (!bookingId) return;
      socket.leave(`booking:${bookingId}`);
    });

    // Live typing status (strictly restricted to joined room participants)
    socket.on('typing', ({ bookingId, isTyping } = {}) => {
      if (!socket.user?._id || !bookingId || !socket.rooms.has(`booking:${bookingId}`)) {
        return;
      }
      socket.to(`booking:${bookingId}`).emit('typing', {
        bookingId,
        userId: socket.user._id,
        userName: socket.user.fullName || socket.user.name || 'Someone',
        isTyping: Boolean(isTyping),
      });
    });

    socket.on('disconnect', () => {
      // Clean disconnect
    });
  });

  return io;
};

/**
 * Returns the initialized Socket.IO instance.
 * @returns {Server|null}
 */
export const getIO = () => io;

export default { initSocket, getIO, canAccessBookingRoom };
