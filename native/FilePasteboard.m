#import <AppKit/AppKit.h>
#include <string.h>

// Return only file references. Reading the pasteboard must be initiated by Paste.
char *mewno_copy_file_urls(NSPasteboard *board) {
    @autoreleasepool {
        NSArray<NSURL *> *urls = [board readObjectsForClasses:@[[NSURL class]]
            options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
        NSMutableArray<NSString *> *paths = [NSMutableArray array];
        for (NSURL *url in urls) {
            if (url.isFileURL && url.path.length) [paths addObject:url.path];
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:paths options:0 error:NULL];
        return json ? strndup(json.bytes, json.length) : NULL;
    }
}

char *mewno_paste_files(void) {
    return mewno_copy_file_urls(NSPasteboard.generalPasteboard);
}
