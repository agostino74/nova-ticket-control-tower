export interface ServiceNowTicketSnapshot {
  number: string;
  title: string;
  description: string;
  openedAt: string;
  priority: string;
}

export interface ServiceNowAdapter {
  getTicketByNumber(number: string): Promise<ServiceNowTicketSnapshot | null>;
}
