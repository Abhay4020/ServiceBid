import { useEffect, useRef } from 'react'
import { io } from 'socket.io-client'
import { useAuth } from '../context/AuthContext'

const SOCKET_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000'

/**
 * useRFQSocket — subscribes to authenticated real-time bid updates for a single RFQ.
 *
 * @param {string|number} rfqId  - The RFQ ID to subscribe to.
 * @param {object} handlers      - Callback handlers:
 *   onBidUpdate(data)           - fired when any bid is placed on this RFQ
 *   onForceClosed(data)         - fired when the RFQ is force-closed
 */
export function useRFQSocket(rfqId, { onBidUpdate, onForceClosed } = {}) {
  const socketRef = useRef(null)
  const { token } = useAuth()

  useEffect(() => {
    if (!rfqId || !token) return

    const socket = io(SOCKET_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
    })
    socketRef.current = socket

    socket.on('connect', () => {
      socket.emit('join_rfq', rfqId)
    })

    if (onBidUpdate) {
      socket.on('bid_update', (data) => {
        if (data.rfq_id === parseInt(rfqId, 10)) onBidUpdate(data)
      })
    }

    if (onForceClosed) {
      socket.on('rfq_force_closed', (data) => {
        if (data.rfq_id === parseInt(rfqId, 10)) onForceClosed(data)
      })
    }

    return () => {
      socket.emit('leave_rfq', rfqId)
      socket.disconnect()
    }
  }, [rfqId, token]) // eslint-disable-line react-hooks/exhaustive-deps

  return socketRef
}
