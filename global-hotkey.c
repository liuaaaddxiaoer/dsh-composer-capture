#include <Carbon/Carbon.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

static volatile sig_atomic_t stopped = 0;
static pid_t parent;
static void stop(int signal) { (void) signal; stopped = 1; }
static OSStatus pressed(EventHandlerCallRef handler, EventRef event, void *context) {
  (void) handler; (void) context;
  EventHotKeyID key;
  OSStatus status = GetEventParameter(event, kEventParamDirectObject, typeEventHotKeyID,
                                     NULL, sizeof(key), NULL, &key);
  if (status == noErr && key.signature == 'DSHC' && key.id == 1) {
    puts("capture"); fflush(stdout);
  }
  return noErr;
}
int main(void) {
  parent = getppid();
  signal(SIGTERM, stop); signal(SIGINT, stop); signal(SIGPIPE, stop);
  EventTypeSpec type = { kEventClassKeyboard, kEventHotKeyPressed };
  EventHandlerRef handler = NULL;
  EventHotKeyRef hotkey = NULL;
  OSStatus status = InstallApplicationEventHandler(pressed, 1, &type, NULL, &handler);
  if (status == noErr) {
    EventHotKeyID id = { 'DSHC', 1 };
    for (int attempt = 0; attempt < 9; ++attempt) {
      status = RegisterEventHotKey(1 /* ANSI S */, cmdKey | shiftKey, id,
                                   GetApplicationEventTarget(), 0, &hotkey);
      if (status == noErr || status != eventHotKeyExistsErr || stopped || getppid() != parent) break;
      usleep(250000); // Let an unloading plugin finish unregistering the same hotkey.
    }
  }
  if (status != noErr) {
    printf("error:%d\n", (int) status); fflush(stdout);
    if (handler) RemoveEventHandler(handler);
    return EXIT_FAILURE;
  }
  puts("registered:Command+Shift+S"); fflush(stdout);
  while (!stopped && getppid() == parent) {
    EventRef event = NULL;
    if (ReceiveNextEvent(0, NULL, 0.25, true, &event) == noErr) {
      SendEventToEventTarget(event, GetEventDispatcherTarget());
      ReleaseEvent(event);
    }
  }
  UnregisterEventHotKey(hotkey); RemoveEventHandler(handler);
  return EXIT_SUCCESS;
}
