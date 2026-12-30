import { describe, expect, it } from 'vitest';
import {
  detectQuickStartUrlHint,
  extractQuickStartFromPayload,
  isSensitiveFieldHint,
  isValidAustralianAbnDigits,
  isValidAustralianMedicareDigits,
  isValidAustralianTfnDigits,
  isValidLuhnPanDigits,
  parseQuickStartFromClipboardText,
  redactSensitiveApp9Tokens,
} from '../../src/quick-start-extractor.js';

describe('Phase C: Clean-Room Quick Start Extractor & APP 3/9/11 Redaction Firewall', () => {
  it('recognizes public URL patterns across common MSP PSAs and ITSM platforms', () => {
    expect(detectQuickStartUrlHint('https://acme.superops.ai/tickets/SUP-8421')).toMatchObject({
      psaId: 'superops',
      psaLabel: 'SuperOps',
      ticketRef: 'SUP-8421',
    });
    expect(
      detectQuickStartUrlHint('https://bmsapac.kaseya.com/MSP/TicketEdit.aspx?ID=44102'),
    ).toMatchObject({
      psaId: 'kaseya_bms',
      psaLabel: 'Kaseya BMS',
      ticketRef: 'BMS-44102',
    });
    expect(detectQuickStartUrlHint('https://acme.halopsa.com/tickets?id=9912')).toMatchObject({
      psaId: 'halopsa',
      psaLabel: 'HaloPSA',
      ticketRef: '#9912',
    });
    expect(
      detectQuickStartUrlHint(
        'https://ww6.autotask.net/Autotask/AutotaskExtend/ExecuteCommand.aspx?Code=OpenTicketDetail&TicketId=114982117',
      ),
    ).toMatchObject({
      psaId: 'autotask',
      psaLabel: 'Datto Autotask',
      ticketRef: '#114982117',
    });
    expect(
      detectQuickStartUrlHint('https://au.myconnectwise.net/ConnectWise.aspx?srRecID=77210'),
    ).toMatchObject({
      psaId: 'connectwise',
      psaLabel: 'ConnectWise PSA',
      ticketRef: '#77210',
    });
    expect(detectQuickStartUrlHint('https://app.atera.com/new/ticket/5519')).toMatchObject({
      psaId: 'atera',
      psaLabel: 'Atera',
      ticketRef: '#5519',
    });
    expect(detectQuickStartUrlHint('https://help.gorelo.io/tickets/GOR-301')).toMatchObject({
      psaId: 'gorelo',
      psaLabel: 'Gorelo',
      ticketRef: 'GOR-301',
    });
    expect(detectQuickStartUrlHint('https://acme.zendesk.com/agent/tickets/4821')).toMatchObject({
      psaId: 'zendesk',
      psaLabel: 'Zendesk',
      ticketRef: 'ZD-4821',
    });
    expect(
      detectQuickStartUrlHint('https://acme.atlassian.net/browse/ITSM-504'),
    ).toMatchObject({
      psaId: 'jira_sm',
      psaLabel: 'Jira Service Management',
      ticketRef: 'ITSM-504',
    });
    expect(detectQuickStartUrlHint('https://portal.halaxy.com/patients/overview')).toMatchObject({
      psaId: 'generic',
      host: 'portal.halaxy.com',
      ticketRef: null,
    });
  });

  it('validates and strips Australian TFNs, Medicare numbers, and Luhn payment cards locally (APP 9 firewall)', () => {
    // Checksum validators
    expect(isValidAustralianTfnDigits('123456782')).toBe(true);
    expect(isValidAustralianTfnDigits('123456789')).toBe(false);
    expect(isValidAustralianMedicareDigits('2428123441')).toBe(true);
    expect(isValidAustralianMedicareDigits('2428123451')).toBe(false);
    expect(isValidLuhnPanDigits('4532015112830366')).toBe(true);
    expect(isValidLuhnPanDigits('4532015112830367')).toBe(false);
    expect(isValidAustralianAbnDigits('51824753556')).toBe(true);

    // APP 9 redaction strips TFN, Medicare, and card PAN while preserving AU mobile numbers
    const scrubbed = redactSensitiveApp9Tokens(
      'Call 0438 221 904 | TFN 123 456 782 | Medicare 2428 12344 1 | Card 4532-0151-1283-0366',
    );
    expect(scrubbed.redactedCount).toBe(3);
    expect(scrubbed.text).toContain('0438 221 904');
    expect(scrubbed.text).not.toContain('123 456 782');
    expect(scrubbed.text).not.toContain('2428 12344 1');
    expect(scrubbed.text).not.toContain('4532-0151-1283-0366');

    expect(isSensitiveFieldHint('Password')).toBe(true);
    expect(isSensitiveFieldHint('Tax File Number')).toBe(true);
    expect(isSensitiveFieldHint('Medicare Card Number')).toBe(true);
    expect(isSensitiveFieldHint('Date of Birth')).toBe(true);
    expect(isSensitiveFieldHint('Requester Name')).toBe(false);
  });

  it('extracts caller details from semantic tab input while ignoring agent email, noreply, ABNs, and sensitive fields', () => {
    const snapshot = extractQuickStartFromPayload(
      {
        url: 'https://acme.superops.ai/tickets/SUP-8421',
        title: 'SUP-8421 — Payroll Bank Account Update | SuperOps',
        selectionText: '',
        mailtoLinks: [
          'mailto:alex@harbour-msp.com.au',
          'mailto:noreply@superops.ai',
          'mailto:sarah.jenkins@bayside-dental.com.au',
          'mailto:accounts@bayside-dental.com.au',
        ],
        telLinks: ['tel:+61 438 221 904', 'tel:02 9012 3456'],
        labeledFields: [
          { label: 'Requester', value: 'Sarah Jenkins' },
          { label: 'Company', value: 'Bayside Dental Clinic' },
          { label: 'Password', value: 'SuperSecret123!' },
          { label: 'Tax File Number', value: '123 456 782' },
        ],
        visibleText:
          'ABN 51 824 753 556\nBSB 062-000\nCustomer accidentally pasted Medicare 2428 12344 1 and TFN 123 456 782.',
        inTabRedactedCount: 0,
      },
      { excludeEmail: 'alex@harbour-msp.com.au' },
    );

    expect(snapshot.source).toBe('active_tab');
    expect(snapshot.psaId).toBe('superops');
    expect(snapshot.psaLabel).toBe('SuperOps');
    expect(snapshot.ticketRef).toBe('SUP-8421');
    expect(snapshot.ticketSubject).toBe('Payroll Bank Account Update');
    expect(snapshot.callerName).toBe('Sarah Jenkins');
    expect(snapshot.callerEmail).toBe('sarah.jenkins@bayside-dental.com.au');
    expect(snapshot.alternateEmails).toEqual(['accounts@bayside-dental.com.au']);
    expect(snapshot.callerMobile).toBe('0438 221 904');
    expect(snapshot.alternatePhones).toEqual(['02 9012 3456']);
    expect(snapshot.companyName).toBe('Bayside Dental Clinic');
    expect(snapshot.redactedCount).toBe(2);
    expect(snapshot.confidence).toBe('high');

    // Verify no sensitive values leaked into any output property
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('SuperSecret123!');
    expect(serialized).not.toContain('123 456 782');
    expect(serialized).not.toContain('2428 12344 1');
    expect(serialized).not.toContain('alex@harbour-msp.com.au');
    expect(serialized).not.toContain('noreply@superops.ai');
    expect(serialized).not.toContain('51 824 753 556');
  });

  it('supports Tier 0 zero-permission Smart Paste from email signatures and ticket headers', () => {
    const pasted = parseQuickStartFromClipboardText(
      `Ticket INC0049210 — Reset Entra ID MFA
From: David Chen
Company: Metro Legal Advisory
Email: david.chen@metro-legal.com.au
Mobile: +61 419 882 310
Note: TFN 123 456 782`,
      { excludeEmail: 'alex@harbour-msp.com.au' },
    );

    expect(pasted.source).toBe('clipboard');
    expect(pasted.psaLabel).toBe('Smart Paste');
    expect(pasted.ticketRef).toBe('INC0049210');
    expect(pasted.callerName).toBe('David Chen');
    expect(pasted.companyName).toBe('Metro Legal Advisory');
    expect(pasted.callerEmail).toBe('david.chen@metro-legal.com.au');
    expect(pasted.callerMobile).toBe('0419 882 310');
    expect(pasted.redactedCount).toBe(1);
    expect(pasted.confidence).toBe('high');
  });
});
