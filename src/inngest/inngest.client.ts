import { Inngest, EventSchemas } from 'inngest';
import type { NotificationSentEventData } from './inngest.types';

// Define event schemas for type safety
type CommunicationEvents = {
  'communication/notification.sent': {
    data: NotificationSentEventData;
  };
};

export const inngest = new Inngest({
  id: 'collabute-communication-service',
  schemas: new EventSchemas().fromRecord<CommunicationEvents>(),
});

export type InngestClient = typeof inngest;
