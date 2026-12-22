#import "TwoFingers.h"

// Declarations only. XCTest offers no public way to hold one finger down while another acts, so this uses what its own
// gestures are built on, the same way Appium does. Test code only; nothing here ships with the game.
@interface NSObject (EventSynthesis)
- (id)initForTouchAtPoint:(CGPoint)point offset:(double)seconds;
- (void)moveToPoint:(CGPoint)point atOffset:(double)seconds;
- (void)liftUpAtOffset:(double)seconds;
- (id)initWithName:(NSString *)name interfaceOrientation:(NSInteger)orientation;
- (void)addPointerEventPath:(id)path;
- (id)eventSynthesizer;
- (void)synthesizeEvent:(id)record completion:(void (^)(BOOL, NSError *))done;
@end

NSString *twoFingers(CGPoint from, CGPoint to, CGPoint button, NSInteger orientation) {
  @try {
    Class Path = NSClassFromString(@"XCPointerEventPath"), Record = NSClassFromString(@"XCSynthesizedEventRecord");
    if (!Path || !Record) return @"classes missing";
    id thumb = [[Path alloc] initForTouchAtPoint:from offset:0];
    for (int i = 1; i <= 10; i++) [thumb moveToPoint:CGPointMake(from.x + (to.x - from.x) * i / 10, from.y + (to.y - from.y) * i / 10) atOffset:0.1 + i * 0.03];
    // The second finger comes and goes while the first keeps its place, then the first moves back.
    id other = [[Path alloc] initForTouchAtPoint:button offset:0.8];
    [other liftUpAtOffset:1.6];
    for (int i = 1; i <= 10; i++) [thumb moveToPoint:CGPointMake(to.x + (from.x - to.x) * i / 10, to.y + (from.y - to.y) * i / 10) atOffset:2.0 + i * 0.03];
    [thumb liftUpAtOffset:2.6];
    id record = [[Record alloc] initWithName:@"two fingers" interfaceOrientation:orientation];
    [record addPointerEventPath:thumb];
    [record addPointerEventPath:other];
    __block NSString *result = @"timed out";
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [[(id)XCUIDevice.sharedDevice eventSynthesizer] synthesizeEvent:record completion:^(BOOL ok, NSError *error) {
      result = ok ? @"ok" : (error.localizedDescription ?: @"failed");
      dispatch_semaphore_signal(done);
    }];
    dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 12 * NSEC_PER_SEC));
    return result;
  } @catch (NSException *e) { return [@"threw " stringByAppendingString:e.reason ?: e.name]; }
}
