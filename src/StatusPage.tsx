/**
 * Copyright (c) 2026 Scott Leister
 * Original repository: https://github.com/scooterusa/meta-showandtell/
 * See the LICENSE file in the repository root.
 */
import {useSyncExternalStore} from 'react';
import {
  Button,
  ButtonRail,
  Page,
  Panel,
  ScrollView,
  TextColor,
  TextStyle,
  TextView,
  Toast,
} from '@wearables-ui-toolkit/mrbd';
import {hostSession, type HostState} from './host/HostSession';
import {readKeyFromUrl} from './shared/key';

const accessKey = readKeyFromUrl();

interface Copy {
  summary: string;
  support: string;
  value: string;
}

function describe(s: HostState, hasKey: boolean): Copy {
  if (s.phase === 'error') {
    return {summary: "Couldn't start sharing", support: s.error ?? 'Something went wrong.', value: 'Stopped'};
  }
  if (s.phase === 'starting') {
    return {
      summary: 'Starting up',
      support: 'Checking your key, then opening the camera and microphone.',
      value: 'Connecting',
    };
  }
  if (s.phase === 'live') {
    const mic = !s.micAvailable ? 'No mic' : s.micMuted ? 'Mic muted' : 'Mic on';
    if (s.link === 'reconnecting') {
      return {
        summary: 'Reconnecting',
        support: 'The connection dropped. It will rejoin on its own while your camera stays on.',
        value: 'Reconnecting',
      };
    }
    if (s.viewers === 0) {
      return {
        summary: 'Live, nobody watching yet',
        support: 'Your camera is on. Send the viewer link and key to the person who should watch.',
        value: `Live · ${mic}`,
      };
    }
    return {
      summary: s.viewers === 1 ? 'Live with 1 viewer' : `Live with ${s.viewers} viewers`,
      support: s.micAvailable
        ? 'They can see what you see and talk with you both ways.'
        : 'They can see what you see. Your microphone is unavailable.',
      value: `Live · ${mic}`,
    };
  }
  if (!hasKey) {
    return {
      summary: 'Access key needed',
      support: 'Open this app from the full link that ends with your 24-character key.',
      value: 'Locked',
    };
  }
  return {
    summary: 'Ready to share',
    support: 'Your camera and microphone stay off until you start sharing.',
    value: 'Not sharing',
  };
}

export function StatusPage() {
  const s = useSyncExternalStore(hostSession.subscribe, hostSession.getState);
  const sharing = s.phase === 'live' || s.phase === 'starting';
  const copy = describe(s, accessKey !== null);

  const handleShare = () => {
    hostSession.toggleSharing(accessKey);
    const {phase} = hostSession.getState();
    Toast.show(
      phase === 'idle'
        ? 'Sharing stopped'
        : phase === 'error'
          ? 'Sharing did not start'
          : 'Starting to share',
    );
  };

  const handleMic = () => {
    hostSession.toggleMic();
    Toast.show(hostSession.getState().micMuted ? 'Microphone muted' : 'Microphone on');
  };

  return (
    <Page headerText="Live view" enableSystemBarInset={false}>
      <div className="action-page-shell">
        <ScrollView insetForHeader tabIndex={0} ariaLabel="Live view status">
          <Panel width="100%">
            <div className="content-inset">
              <TextView as="p" textStyle={TextStyle.BODY2_EMPHASIZED}>
                {copy.summary}
              </TextView>
              <TextView as="p" textStyle={TextStyle.BODY2}>
                {copy.support}
              </TextView>
              <TextView as="p" textStyle={TextStyle.LABEL} textColor={TextColor.SECONDARY}>
                STATUS
              </TextView>
              <TextView as="p" textStyle={TextStyle.META1}>
                {copy.value}
              </TextView>
            </div>
          </Panel>
        </ScrollView>
        <div className="action-dock">
          <ButtonRail>
            <Button
              title={sharing ? 'Stop sharing' : 'Start sharing'}
              onClick={handleShare}
            />
            <Button
              title={s.micMuted ? 'Unmute' : 'Mute'}
              onClick={handleMic}
              disabled={s.phase !== 'live' || !s.micAvailable}
            />
          </ButtonRail>
        </div>
      </div>
    </Page>
  );
}
