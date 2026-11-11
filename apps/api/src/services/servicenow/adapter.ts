export interface ServiceNowTicketSnapshot {
  number: string;
  title: string;
  description: string;
  openedAt: string;
  priority: string;
}

export interface ServiceNowAdapter {
  // TODO: evolvere il contratto solo dopo aver definito i requisiti d'integrazione (docs/ARCHITECTURE.md).
  getTicketByNumber(number: string): Promise<ServiceNowTicketSnapshot | null>;
}
