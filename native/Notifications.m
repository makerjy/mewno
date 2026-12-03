#import <Cocoa/Cocoa.h>
#import <UserNotifications/UserNotifications.h>

extern void mewno_notification_clicked(const char *, const char *);
static NSString *str(const char *value) { return [NSString stringWithUTF8String:value]; }
@interface MewnoNotifications : NSObject<UNUserNotificationCenterDelegate>
@end
@implementation MewnoNotifications
- (void)userNotificationCenter:(UNUserNotificationCenter *)center willPresentNotification:(UNNotification *)notification withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completion {
    completion(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList);
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center didReceiveNotificationResponse:(UNNotificationResponse *)response withCompletionHandler:(void (^)(void))completion {
    NSDictionary *info = response.notification.request.content.userInfo;
    mewno_notification_clicked([info[@"session"] UTF8String], [info[@"kind"] UTF8String]);
    dispatch_async(dispatch_get_main_queue(), ^{ [NSApp activateIgnoringOtherApps:YES]; [[NSApp windows].firstObject makeKeyAndOrderFront:nil]; });
    completion();
}
@end
void mewno_notifications_init(void) {
    static MewnoNotifications *delegate;
    delegate = [MewnoNotifications new];
    UNUserNotificationCenter.currentNotificationCenter.delegate = delegate;
    [UNUserNotificationCenter.currentNotificationCenter removeAllPendingNotificationRequests];
}
void mewno_authorize(void) {
    [UNUserNotificationCenter.currentNotificationCenter requestAuthorizationWithOptions:UNAuthorizationOptionAlert completionHandler:^(BOOL granted, NSError *error) {}];
}
int mewno_permission(void) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block NSInteger status = -1;
    [UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
        status = settings.authorizationStatus;
        dispatch_semaphore_signal(done);
    }];
    if (dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,NSEC_PER_SEC))) return -1;
    return (int)status;
}
void mewno_cancel(const char *session) {
    NSString *key = [str(session) stringByAppendingString:@"-warn"];
    [UNUserNotificationCenter.currentNotificationCenter removePendingNotificationRequestsWithIdentifiers:@[key]];
    [UNUserNotificationCenter.currentNotificationCenter removeDeliveredNotificationsWithIdentifiers:@[key,[str(session) stringByAppendingString:@"-silence"]]];
}
void mewno_notify(const char *session, const char *kind, const char *title, const char *body, double delay) {
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = str(title); content.body = str(body);
    content.userInfo = @{@"session": str(session), @"kind": str(kind)};
    NSString *key = [NSString stringWithFormat:@"%@-%@",str(session),str(kind)];
    UNNotificationTrigger *trigger = delay > 0 ? [UNTimeIntervalNotificationTrigger triggerWithTimeInterval:MAX(1,delay) repeats:NO] : nil;
    [UNUserNotificationCenter.currentNotificationCenter addNotificationRequest:[UNNotificationRequest requestWithIdentifier:key content:content trigger:trigger] withCompletionHandler:^(NSError *error) { if (error) NSLog(@"Mewno notification: %@",error.localizedDescription); }];
}
